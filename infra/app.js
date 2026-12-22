import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { serverFront, driveFront, switchFront, railTexture, doorTexture, vmFront, botFace } from './hardware.js';
import { buildModel, STATE } from './model.js';
import { renderPanel, tipText, esc, num, logo, iconUrl } from './panel.js';

// ---------------- 사내에서 바꿀 만한 값 ----------------
const q = new URLSearchParams(location.search);
const INVENTORY_URL = q.get('inventory') || './infra/inventory.json';   // 구성 (가끔 바뀜)
const STATUS_URL = q.get('status') || './infra/status.json';            // 상태 (자주 바뀜)
const REFRESH_SEC = 30;
const STALE_MIN = 10;     // 상태가 이보다 오래되면 경고 (샘플 데이터는 제외)
const COLOR = {
  bg: 0xe9eff6, plate: 0xffffff, frame: 0xdde6ef, rack: 0x3a4f66, node: 0x3f556c, minio: 0x1f5c86, dim: 0xd3dde7,
  ok: 0x9fc0af, warn: 0xf0a21c, failed: 0xe02b20, healing: 0x2b83e0, off: 0xaebccb,
};

const $ = id => document.getElementById(id);
const stage = $('stage'), labelBox = $('labels'), tip = $('tip'), panel = $('panel');
let model = null, view = 'all', sel = null, world = null, pickables = [], labels = [], bounds = {};

// ---------------- 장면 ----------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;   // 그림자는 물체가 바뀔 때만 다시 만든다
stage.prepend(renderer.domElement);
const canvas = renderer.domElement;
const scene = new THREE.Scene();
scene.background = new THREE.Color(COLOR.bg);
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
const controls = new OrbitControls(camera, canvas);
controls.maxPolarAngle = Math.PI * 0.48;
controls.minDistance = 1.5;
controls.addEventListener('change', () => draw());
controls.addEventListener('start', () => { fly = null; });
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.45;
scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c4c1, 0.95));
const sun = new THREE.DirectionalLight(0xffffff, 1.45);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.02; sun.shadow.radius = 5;
scene.add(sun, sun.target);

const BOX = new THREE.BoxGeometry(1, 1, 1);
const mats = new Map();
const mat = (color, opt = {}) => {
  const k = color + JSON.stringify(opt);
  if (!mats.has(k)) mats.set(k, new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, ...opt }));
  return mats.get(k);
};
function box(parent, w, h, d, x, y, z, m, { cast = true, receive = true, obj } = {}) {
  const b = new THREE.Mesh(BOX, m);
  b.scale.set(w, h, d); b.position.set(x, y, z); b.castShadow = cast; b.receiveShadow = receive;
  parent.add(b);
  if (obj) { b.userData.obj = obj; pickables.push(b); }
  return b;
}
function nameplate(text, sub, bg = '#303b40') {
  const c = document.createElement('canvas'); c.width = 256; c.height = 96;
  const g = c.getContext('2d');
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, 256, 96); }
  g.fillStyle = bg ? '#ffffff' : '#22384d'; g.font = `600 ${sub ? 42 : 50}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, sub ? 28 : 50, 240);
  if (sub) { g.font = '500 36px system-ui, sans-serif'; g.fillStyle = '#c4d8e2'; g.fillText(sub, 128, 72, 240); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return new THREE.MeshBasicMaterial({ map: t, transparent: !bg });
}

// 랙 크기는 실제 비율: 폭 600mm = 1.24, 1U = 44.45mm, 깊이 1070mm, 장비 폭 482.6mm(19인치)
const MM = 1.24 / 600, RW = 600 * MM, RD = 1070 * MM, RGAP = 0.02, UH = 44.45 * MM, BASE = 0.2, NW = 482.6 * MM, ND = 760 * MM;
const FZ = RD / 2 - 0.1;       // 장비 앞면의 z
const VD = 1.2;                // VM 선반 깊이
const CELL = 0.44;

function label(cls, html, pos, prio, { obj, shift = [0, 0], half } = {}) {
  const el = document.createElement(obj ? 'button' : 'div');
  el.className = 'lb ' + cls; el.innerHTML = html;
  if (obj) el.onclick = () => select(obj);
  labelBox.append(el);
  labels.push({ el, pos, prio, shift, w: el.offsetWidth, h: el.offsetHeight, fixed: cls === 'on', half });
  return el;
}

const driveMat = new Map();
function driveMats(state) {
  if (!driveMat.has(state)) {
    const bad = state !== 'ok', c = '#' + COLOR[state].toString(16).padStart(6, '0'), map = driveFront(bad ? c : null);
    const face = new THREE.MeshStandardMaterial({ map, roughness: 0.5, metalness: 0.2, ...(bad ? { emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.45 } : {}) });
    const side = mat(bad ? COLOR[state] : 0x33475c);
    driveMat.set(state, [side, side, side, side, face, side]);
  }
  return driveMat.get(state);
}
let doorsClosed = false, doors = [];
$('door').onclick = e => {
  doorsClosed = !doorsClosed; doors.forEach(d => { d.visible = doorsClosed; });
  e.currentTarget.textContent = doorsClosed ? '랙 문 열기' : '랙 문 닫기'; draw();
};
const nodeColor = n => n.state !== 'ok' ? COLOR[n.state] : n.minio ? COLOR.minio : COLOR.node;

// VM 하나: 아래는 이름과 상태등이 있는 받침, 위는 받은 크기만큼의 유리 케이스, 안의 두 막대는 CPU와 메모리 사용률
const EDGE = new THREE.EdgesGeometry(BOX);
const lineMat = c => { const k = 'line' + c; if (!mats.has(k)) mats.set(k, new THREE.LineBasicMaterial({ color: c })); return mats.get(k); };
const tint = (c, t) => new THREE.Color(c).lerp(new THREE.Color(0xffffff), t).getHex();
const VP = 0.36;   // 받침 높이 (게이지가 들어간다)
// 로고 그림을 미리 읽어 둔다. 없거나 못 읽으면 기본 막대로 나온다
const icons = new Map();
async function loadIcons(names) {
  await Promise.all([...new Set(names)].filter(n => iconUrl(n) && !icons.has(n)).map(async n => {
    try {
      const img = new Image(); img.src = iconUrl(n); await img.decode();
      const c = document.createElement('canvas'); c.width = c.height = 256; c.getContext('2d').drawImage(img, 8, 8, 240, 240);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      icons.set(n, new THREE.MeshBasicMaterial({ map: t, transparent: true }));
    } catch { console.warn(`로고를 읽지 못했습니다: ${n}`); icons.set(n, null); }
  }));
}
function vmModel(v, w, h, x, y, z) {
  const D = 0.3, P = VP, g = new THREE.Group(); g.position.set(x, y, z); world.add(g);
  const on = v.state !== 'off', gh = h - P - 0.02;
  v.foot = box(g, w, P, D, 0, P / 2, 0, mat(COLOR.dim), { obj: v });
  const css = v.state === 'ok' ? '#2fb56a' : '#' + COLOR[v.state].toString(16).padStart(6, '0');
  v.plate = new THREE.Mesh(new THREE.PlaneGeometry(w, P), new THREE.MeshBasicMaterial({ map: vmFront(v, w / P, model.target, css), transparent: true }));
  v.plate.position.set(0, P / 2, D / 2 + 0.002); g.add(v.plate);
  v.mesh = box(g, w * 0.96, gh, D * 0.94, 0, P + gh / 2, 0, mat(0xffffff, { transparent: true, opacity: 0.2, roughness: 0.15, depthWrite: false }), { obj: v, cast: false, receive: false });
  v.edge = new THREE.LineSegments(EDGE, null); v.edge.scale.copy(v.mesh.scale); v.edge.position.copy(v.mesh.position); g.add(v.edge);
  v.cap = box(g, w, 0.02, D, 0, h - 0.01, 0, mat(COLOR.dim), { obj: v });
  // 막대: 왼쪽 CPU, 오른쪽 메모리. 흐린 부분은 받아 두고 쓰지 않는 몫
  v.bars = []; v.bot = [];
  const mark = !v.avatar && icons.get(v.service.icon);
  if (mark) {   // 로고 판: 어느 서비스의 VM인지 멀리서도 알 수 있게
    const sz = Math.min(w * 0.72, gh * 0.8), cy = P + 0.02 + sz / 2;
    const tile = new THREE.Mesh(BALL, mat(0xffffff)); tile.scale.set(sz * 0.62, sz * 0.62, 0.02); tile.position.set(0, cy + sz * 0.06, 0); tile.castShadow = true; g.add(tile);
    const pl = new THREE.Mesh(new THREE.PlaneGeometry(sz * 0.78, sz * 0.78), mark); pl.position.set(0, cy + sz * 0.06, 0.024); g.add(pl);
    v.mark = pl;
    return;
  }
  if (v.avatar) { helper(g, v, Math.min(w * 1.3, gh * 0.92), P + 0.004); return; }
  [v.cpuPct, v.memPct].forEach((pct, i) => {
    const bx = (i ? 1 : -1) * w * 0.21, full = gh - 0.05, bw = w * 0.3;
    box(g, bw, 0.012, D * 0.5, bx, P + 0.006, 0, mat(0xffffff), { cast: false });
    if (!on || pct == null) return;
    const bh = Math.max(0.015, full * Math.min(100, pct) / 100);
    v.bars.push([box(g, bw, bh, D * 0.5, bx, P + 0.012 + bh / 2, 0, mat(COLOR.dim)), i ? 0.45 : 0]);
  });
}
// 고르지 않은 것은 회색으로 죽이지 않고 원래 색을 연하게 한다
const FADE = 0.58;
// 일꾼 로봇 (이 화면을 위해 만든 캐릭터). inventory.json의 VM에 "avatar": true를 적으면 막대 대신 나온다
let bots = [];
const faceMats = new Map();
function helper(parent, v, size, y) {
  const mood = v.state === 'off' || v.state === 'failed' ? 'sleep' : v.measured && Math.max(v.cpuPct, v.memPct) >= model.target ? 'work' : 'idle';
  if (!faceMats.has(mood)) faceMats.set(mood, new THREE.MeshBasicMaterial({ map: botFace(mood), transparent: true }));
  const g = new THREE.Group(); g.scale.setScalar(size); g.position.y = y; parent.add(g);
  const list = [], ball = (sx, sy, sz, x, yy, z, color, own) => {
    const m = new THREE.Mesh(BALL, mat(color)); m.scale.set(sx, sy, sz); m.position.set(x, yy, z); m.castShadow = true; m.userData.obj = v; pickables.push(m); g.add(m); list.push([m, color, own]); return m;
  };
  const skin = 0xf6b79c;
  for (const x of [-1, 1]) { ball(0.1, 0.05, 0.13, x * 0.13, 0.05, 0.03, 0x4b6a8a); ball(0.055, 0.12, 0.055, x * 0.29, mood === 'work' && x > 0 ? 0.42 : 0.27, 0.05, skin); }
  ball(0.24, 0.22, 0.19, 0, 0.27, 0, 0, true);          // 작업복은 파트 색
  ball(0.33, 0.25, 0.23, 0, 0.64, 0, skin);
  const stick = new THREE.Mesh(BOX, mat(0x4b6a8a)); stick.scale.set(0.022, 0.14, 0.022); stick.position.set(0, 0.92, 0); g.add(stick); list.push([stick, 0x4b6a8a]);
  ball(0.045, 0.045, 0.045, 0, 1.0, 0, mood === 'work' ? 0x35ad74 : mood === 'idle' ? 0xf0a21c : 0xaebccb);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.316), faceMats.get(mood)); face.position.set(0, 0.64, 0.236); g.add(face);
  if (mood === 'sleep') g.rotation.z = 0.12;
  if (mood === 'work') bots.push({ g, y, amp: size * 0.05, sec: 1.5 - (v.cpuPct || 0) / 100 * 0.7, phase: v.id.length + v.id.charCodeAt(v.id.length - 1) });
  v.bot = list;
}
function paintVm(v, color, on) {
  const base = v.state === 'ok' ? color : COLOR[v.state], c = on ? base : tint(base, FADE);
  v.cap.material = mat(c); v.edge.material = lineMat(c); v.foot.material = mat(tint(base, on ? 0.72 : 0.88));
  v.bot.forEach(([m, col, own]) => { const b = own ? color : col; m.material = mat(on ? b : tint(b, FADE)); });
  v.plate.material.opacity = on ? 1 : 0.45;
  v.bars.forEach(([b, t]) => { b.material = mat(on ? tint(color, t) : tint(color, FADE + t * 0.3)); });
}

// ---------------- 연결선 ----------------
// 선의 무늬(연한 바탕에 진한 빛)를 길이 방향으로 밀어서 흐르는 것처럼 보이게 한다
const flowMats = new Map();
function flowMat(base, peak) {
  const k = base + '/' + peak;
  if (!flowMats.has(k)) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 4;
    const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 256, 0), css = x => '#' + new THREE.Color(x).getHexString();
    gr.addColorStop(0, css(base)); gr.addColorStop(0.35, css(base)); gr.addColorStop(0.8, css(peak)); gr.addColorStop(0.9, css(peak)); gr.addColorStop(1, css(base));
    g.fillStyle = gr; g.fillRect(0, 0, 256, 4);
    const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
    flowMats.set(k, new THREE.MeshBasicMaterial({ map: t }));
  }
  return flowMats.get(k);
}
const BALL = new THREE.SphereGeometry(1, 16, 12);
const curve = pts => new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)), false, 'catmullrom', 0.4);
const line3 = (a, b) => new THREE.LineCurve3(new THREE.Vector3(...a), new THREE.Vector3(...b));
function tube(parent, c, r, m, seg = 24, wave = 0.7) {
  const geo = new THREE.TubeGeometry(c, seg, r, 10), uv = geo.attributes.uv, n = Math.max(1, Math.round(c.getLength() / wave));
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * n);   // 빛의 간격이 선 길이와 상관없이 비슷하게
  const t = new THREE.Mesh(geo, m); parent.add(t); return t;
}
// k8s: 노드들이 앞쪽 공용 네트워크 선에 매달린다. 꺼진 노드는 선에서 떨어져 있다
function clusterNet(s) {
  const R = 0.012, rows = new Map();
  const seg = (a, b, on = true) => s.wires.push([tube(world, line3(a, b), R, mat(COLOR.dim), 1), on]);
  for (const v of s.vms) { const k = v.at.z.toFixed(3); rows.set(k, [...(rows.get(k) || []), v]); }
  const busZ = v => v.at.z + (rows.size > 1 ? 0.18 : 0.215), busY = v => v.at.y + 0.018;
  const ends = [...rows.values()].map(l => [l[0], l[l.length - 1]]);
  for (const [a, b] of ends) seg([a.at.x, busY(a), busZ(a)], [b.at.x, busY(b), busZ(b)]);
  for (let i = 1; i < ends.length; i++) { const [p, q] = [ends[i - 1][0], ends[i][0]], x = p.at.x - p.at.w / 2 - 0.03; seg([x, busY(p), busZ(p)], [x, busY(q), busZ(q)]); seg([x, busY(p), busZ(p)], [p.at.x, busY(p), busZ(p)]); seg([x, busY(q), busZ(q)], [q.at.x, busY(q), busZ(q)]); }
  for (const v of s.vms) {
    const joint = new THREE.Mesh(BALL, mat(COLOR.dim)); joint.scale.setScalar(R * 1.7); joint.position.set(v.at.x, busY(v), busZ(v)); world.add(joint); s.wires.push([joint, !v.down]);
    if (!v.down) seg([v.at.x, busY(v), busZ(v)], [v.at.x, busY(v), v.at.z + 0.14]);
  }
}
// 두 VM 사이의 화살표 선 (복제, DB 연결)
function vmLink(s, l) {
  const A = l.from.at, B = l.to.at, dir = Math.sign(B.x - A.x) || 1, near = Math.abs(A.z - B.z) < 0.01 && Math.abs(s.vms.indexOf(l.from) - s.vms.indexOf(l.to)) === 1;
  const y = A.y + 0.08, x0 = A.x + dir * A.w / 2, x1 = B.x - dir * (B.w / 2 + 0.05), fz = 0.24;
  // 옆 VM이면 받침 사이를 살짝 휘어 잇고, 떨어져 있으면 앞으로 돌아간다
  const pts = near ? [[x0, y, A.z], [(x0 + x1) / 2, y + 0.05, A.z], [x1, y, B.z]]
    : [[A.x, y, A.z + 0.15], [A.x + dir * 0.06, y - 0.03, A.z + fz], [B.x - dir * 0.06, y - 0.03, B.z + fz], [B.x, y, B.z + 0.2]];
  const c = curve(pts);
  s.wires.push([tube(world, c, 0.012, mat(COLOR.dim), 32, 0.35), l.up]);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.065, 20), mat(COLOR.dim));
  tip.position.copy(c.getPoint(1)).addScaledVector(c.getTangent(1), 0.02); tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), c.getTangent(1));
  world.add(tip); s.wires.push([tip, l.up, true]);
  if (l.label) label('link', l.up ? esc(l.label) : '끊김', new THREE.Vector3((A.x + B.x) / 2, y + (near ? 0.16 : 0), A.z + (near ? 0 : fz)), 6);
}
// 서버마다 같은 랙의 스위치까지, 랙끼리는 스위치끼리 잇는다
function rackCables(racks, x0) {
  const col = [[0x5aa9e6, 0xe4f4ff], [0xf2b8cf, 0xffffff]], first = [];
  racks.forEach((r, ri) => {
    const sws = r.nodes.filter(n => n.role === 'switch').sort((a, b) => b.u - a.u), hosts = r.nodes.filter(n => n.role !== 'switch').sort((a, b) => b.u - a.u);
    r.nodes.forEach(n => { n.cables = []; });
    first.push(sws[0]);
    const z = FZ + 0.03;
    sws.slice(0, 2).forEach((sw, si) => hosts.forEach((n, i) => {
      const side = si ? 1 : -1, px = side * NW * (0.12 + i * 0.045), ex = side * (RW / 2 - 0.075 - (i % 4) * 0.014), y0 = sw.mesh.position.y, y1 = n.mesh.position.y;
      const c = curve([[px, y0, z], [px + side * 0.03, y0 - 0.035, z + 0.05], [ex, y0 - 0.1, z + 0.045], [ex, (y0 + y1) / 2, z + 0.03], [ex, y1 + 0.07, z + 0.035], [side * (NW / 2 - 0.02), y1, z]]);
      const live = !['off', 'failed'].includes(n.state) && !['off', 'failed'].includes(sw.state);
      n.cables.push(tube(r.mesh, c, 0.0075, live ? flowMat(...col[si]) : mat(COLOR.off), 48, 1.4));
    }));
    const p = ri && first[ri - 1];
    if (p && sws[0]) {
      const y0 = p.mesh.position.y, y1 = sws[0].mesh.position.y, a = x0(ri - 1) + NW * 0.38, b = x0(ri) - NW * 0.3, zz = RD / 2 + 0.03;
      const c = curve([[a, y0, z], [a + 0.05, y0 - 0.02, zz], [(a + b) / 2, (y0 + y1) / 2 - 0.05, zz + 0.03], [b - 0.05, y1 - 0.02, zz], [b, y1, z]]);
      tube(world, c, 0.012, flowMat(0x4fc3b5, 0xe6fffa), 32, 1);
    }
  });
}

function build() {
  if (world) {
    scene.remove(world);
    world.traverse(o => { if (o.geometry && o.geometry !== BOX && o.geometry !== EDGE && o.geometry !== BALL) o.geometry.dispose();
      if ([...driveMat.values(), ...flowMats.values(), ...faceMats.values(), ...icons.values()].includes(o.material)) return;   // 디스크와 연결선 재질은 계속 쓴다
      for (const mt of [o.material].flat()) if (mt?.map) { mt.map.dispose(); mt.dispose(); }
    });
  }
  world = new THREE.Group(); scene.add(world);
  pickables = []; labels = []; doors = []; bots = []; labelBox.textContent = '';
  const m = model;

  // 1) 베어메탈 랙
  const rackW = Math.max(1, m.racks.length) * (RW + RGAP) - RGAP;
  let rackTop = 0;
  m.racks.forEach((r, i) => {
    const g = new THREE.Group(); g.position.x = i * (RW + RGAP) + RW / 2; world.add(g); r.mesh = g;
    const H = BASE + r.units * UH + 0.1, black = mat(COLOR.rack, { metalness: 0.35, roughness: 0.5 }), steel = mat(0xb4c2d0, { metalness: 0.7, roughness: 0.4 });
    rackTop = Math.max(rackTop, H);
    for (const x of [-1, 1]) {
      for (const z of [-1, 1]) {
        box(g, 0.07, H - 0.06, 0.07, x * (RW / 2 - 0.035), H / 2 + 0.03, z * (RD / 2 - 0.035), black);
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.06, 16), steel); foot.position.set(x * (RW / 2 - 0.1), 0.03, z * (RD / 2 - 0.12)); g.add(foot);
      }
      box(g, 0.015, H - 0.16, RD - 0.14, x * (RW / 2 - 0.012), H / 2 + 0.02, 0, black);
      // 19인치 레일: 사각 구멍과 U 번호
      const rail = new THREE.Mesh(new THREE.PlaneGeometry(0.075, r.units * UH), new THREE.MeshStandardMaterial({ map: railTexture(r.units, x), roughness: 0.6, metalness: 0.2 }));
      rail.position.set(x * (NW / 2 + 0.0375), BASE + r.units * UH / 2, FZ - 0.004); g.add(rail);
      box(g, 0.02, r.units * UH, 0.08, x * (NW / 2 - 0.012), BASE + r.units * UH / 2, FZ - 0.05, black, { cast: false });
      box(g, 0.05, r.units * UH, 0.05, x * (NW / 2 - 0.01), BASE + r.units * UH / 2, -RD / 2 + 0.3, black, { cast: false });
      // 뒤쪽 세로 전원 분배기(PDU)
      box(g, 0.1, r.units * UH * 0.92, 0.09, x * (RW / 2 - 0.13), BASE + r.units * UH / 2, -RD / 2 + 0.14, mat(0x52687f), { cast: false });
      for (let k = 0; k < 12; k++) box(g, 0.055, 0.1, 0.01, x * (RW / 2 - 0.13), BASE + r.units * UH * (0.09 + k * 0.075), -RD / 2 + 0.19, mat(k % 4 === 3 ? 0xc7685f : 0x2a3b4d), { cast: false });
    }
    box(g, RW, 0.05, RD, 0, H - 0.025, 0, black);
    box(g, RW, 0.08, RD, 0, 0.1, 0, black);
    box(g, RW - 0.14, 0.08, 0.03, 0, BASE - 0.05, RD / 2 - 0.02, black);
    box(g, RW - 0.14, 0.08, 0.03, 0, H - 0.07, RD / 2 - 0.02, black);
    box(g, RW - 0.1, H - 0.2, 0.012, 0, H / 2, -RD / 2 + 0.02, mat(0x4b627a, { metalness: 0.2 }));
    // 앞문: 타공 철판. 기본은 떼어 둔 상태이고 단추로 닫아 볼 수 있다
    const door = new THREE.Group(); door.position.set(0, H / 2 + 0.03, RD / 2 + 0.02); door.visible = doorsClosed; g.add(door); doors.push(door);
    const dt = doorTexture(); dt.repeat.set(26, 26 * (H - 0.2) / (RW - 0.14));
    const perf = new THREE.Mesh(new THREE.PlaneGeometry(RW - 0.14, H - 0.2), new THREE.MeshStandardMaterial({ map: dt, transparent: true, roughness: 0.5, metalness: 0.4, depthWrite: false })); door.add(perf);
    for (const x of [-1, 1]) box(door, 0.07, H - 0.06, 0.03, x * (RW / 2 - 0.035), 0, 0, black, { cast: false });
    for (const y of [-1, 1]) box(door, RW - 0.14, 0.07, 0.03, 0, y * (H / 2 - 0.065), 0, black, { cast: false });
    box(door, 0.035, 0.34, 0.04, RW / 2 - 0.035, 0, 0.03, steel, { cast: false });
    label('box', `<b>${esc(r.name || r.id)}</b>`, new THREE.Vector3(g.position.x, BASE / 2, RD / 2), 5);
    for (const n of r.nodes) {
      const h = n.h * UH - 0.006, ng = new THREE.Group(), sw = n.role === 'switch', depth = sw ? ND * 0.6 : ND;
      ng.position.set(0, BASE + (n.u - 1 + n.h / 2) * UH, 0); g.add(ng); n.mesh = ng;
      // 몸통은 강판, 앞판은 무늬를 입힌 판
      const inner = NW - 0.07;
      box(ng, inner, h, depth, 0, 0, FZ - depth / 2, mat(0xcbd7e2, { metalness: 0.6, roughness: 0.42 }), { obj: n });
      box(ng, inner * 0.94, 0.004, depth * 0.3, 0, h / 2, FZ - depth * 0.2, mat(0xb9c7d4, { metalness: 0.6, roughness: 0.5 }), { cast: false });
      for (const x of [-1, 1]) box(ng, 0.014, Math.min(h * 0.6, 0.06), depth, x * (inner / 2 + 0.009), 0, FZ - depth / 2 - 0.02, mat(0x9fb0c0, { metalness: 0.7, roughness: 0.35 }), { cast: false });
      const bays = n.drives.length, LX = 0.25, pitch = bays ? Math.min(0.046, (NW - LX - 0.06) / bays) : 0;
      const tex = sw ? switchFront(n) : serverFront(n, { bg: '#' + nodeColor(n).toString(16).padStart(6, '0'), tag: n.part?.color, sub: n.h > 1 && n.minio ? 'MinIO' : '', aspect: NW / h, bayFrom: LX / NW, bayTo: (LX + pitch * bays) / NW });
      const front = new THREE.Mesh(BOX, [0, 0, 0, 0, 1, 0].map(f => f ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.25 }) : mat(COLOR.rack)));
      front.scale.set(NW, h, 0.02); front.position.z = FZ + 0.01; front.castShadow = true; front.userData.obj = n; pickables.push(front); ng.add(front);
      const fz = FZ + 0.02;
      for (const d of n.drives) {
        const bad = d.state !== 'ok', x = -NW / 2 + LX + pitch * (d.slot - 0.5), dep = bad ? 0.05 : 0.022;
        d.mesh = new THREE.Mesh(BOX, driveMats(d.state)); d.mesh.scale.set(pitch * 0.9, h * 0.88, dep); d.mesh.position.set(x, 0, fz + dep / 2);
        d.mesh.userData.obj = d; pickables.push(d.mesh); ng.add(d.mesh);
        if (bad) label(`pin ${d.state}`, `${esc(n.id)} 슬롯 ${d.slot} ${STATE[d.state]}`, new THREE.Vector3(g.position.x + x, ng.position.y + h / 2, fz + 0.05), d.state === 'failed' ? 0 : 1, { obj: d, shift: [0, -16] });
      }
      if (n.state !== 'ok') label(`pin ${n.state}`, `${esc(n.id)} ${STATE[n.state]}`, new THREE.Vector3(g.position.x, ng.position.y + h / 2, FZ), 0, { obj: n, shift: [0, -16] });
    }
  });
  const pad = 0.3, plateZ = RD / 2 + 0.55;
  box(world, rackW + pad * 2, 0.04, RD + 1.1, rackW / 2, -0.02, 0, mat(COLOR.plate), { cast: false });
  label('zone', m.minioNodes.length ? `베어메탈 서버 (k8s), ${logo('minio')}MinIO ${m.minioNodes.length}대` : '베어메탈 서버 (k8s)', new THREE.Vector3(rackW / 2, 0, plateZ), 3, { shift: [0, 14] });

  rackCables(m.racks, i => i * (RW + RGAP) + RW / 2);

  // 2) VM 플랫폼: 선반 한 칸 = 서비스 하나, 기둥 높이 = vCPU
  const vx = rackW + 0.9, SH = 1.34, VZ = RD / 2 - VD / 2, TRAY = 0.2, GAP = 0.08;
  const maxCols = Math.max(8, Math.ceil(Math.max(0, ...m.services.map(s => s.vms.length)) / 3));
  const shelves = [];
  for (const s of m.services) {
    const n = Math.min(maxCols, Math.max(2, s.vms.length));
    let r = shelves[shelves.length - 1];
    if (!r || r.n + n > maxCols) shelves.push(r = { n: 0, bays: [] });
    r.bays.push({ s, n }); r.n += n;
  }
  const vw = maxCols * CELL + 0.3, cabH = BASE + shelves.length * SH + 0.06;
  const maxCpu = Math.max(1, ...m.vms.map(v => v.vcpu || 0));
  box(world, vw, BASE, VD, vx + vw / 2, BASE / 2, VZ, mat(COLOR.frame));
  box(world, vw, 0.05, VD, vx + vw / 2, cabH, VZ, mat(COLOR.frame));
  for (const x of [vx - 0.02, vx + vw + 0.02]) for (const z of [-1, 1]) box(world, 0.04, cabH + 0.025, 0.04, x, (cabH + 0.025) / 2, VZ + z * (VD / 2 - 0.02), mat(COLOR.frame));
  box(world, vw, cabH, 0.02, vx + vw / 2, cabH / 2, RD / 2 - VD + 0.01, mat(0xf7fafd), { cast: false });
  shelves.forEach((r, ri) => {
    const y = BASE + (shelves.length - 1 - ri) * SH; let x = vx;
    for (const { s, n } of r.bays) {
      const w = vw * n / r.n, iw = w - GAP, cx = x + w / 2, top = y + TRAY; x += w;
      box(world, iw, TRAY, VD - 0.06, cx, y + TRAY / 2, VZ, mat(COLOR.plate), { obj: s });
      s.base = box(world, iw, TRAY, 0.03, cx, y + TRAY / 2, RD / 2 - 0.015, mat(s.part.color), { obj: s, cast: false });
      s.lab = label('on', `${logo(s.icon)}<b>${esc(s.name)}</b> ${s.cluster ? `${esc(s.cluster)}, ` : ''}VM ${s.vms.length}대`, new THREE.Vector3(cx, y + TRAY / 2, RD / 2), -1, { half: iw / 2 });
      s.cage = []; s.wires = [];
      if (s.cluster) {   // VM을 묶은 클러스터는 테두리로 감싼다
        const ch = SH - TRAY - 0.1, zf = RD / 2 - 0.05, cm = mat(s.part.color);
        for (const sx of [-1, 1]) s.cage.push(box(world, 0.025, ch, 0.025, cx + sx * (iw / 2 - 0.02), top + ch / 2, zf, cm, { cast: false }));
        s.cage.push(box(world, iw - 0.015, 0.025, 0.025, cx, top + ch, zf, cm, { cast: false }));
      }
      const cols = Math.min(s.vms.length, maxCols), rows = Math.ceil(s.vms.length / maxCols), cell = (iw - 0.1) / Math.max(1, cols), step = cols > 1 ? Math.min(0.74, (iw - 0.14 - Math.min(0.36, cell * 0.86)) / (cols - 1)) : 0;
      s.vms.forEach((v, k) => {
        const h = VP + 0.24 + (v.vcpu || 0) / maxCpu * 0.32, bw = Math.min(0.36, cell * 0.86), deep = rows - 1 - Math.floor(k / maxCols);
        const px = cx + (k % maxCols - (cols - 1) / 2) * step, pz = RD / 2 - 0.3 - (rows - 1 - deep) * 0.36;
        vmModel(v, bw, h, px, top, pz); v.at = { x: px, y: top, z: pz, w: bw };
        if (v.state !== 'ok') label(`pin ${v.state}`, `${esc(v.id)} ${STATE[v.state]}`, new THREE.Vector3(px, top + VP * 0.3, pz + 0.15), 1, { obj: v });
      });
      if (s.cluster) clusterNet(s);
      s.links.forEach(l => vmLink(s, l));
    }
  });
  box(world, vw + pad * 2, 0.04, RD + 1.1, vx + vw / 2, -0.02, 0, mat(COLOR.plate), { cast: false });
  label('zone', 'VM (받아서 쓰는 가상 서버)', new THREE.Vector3(vx + vw / 2, 0, plateZ), 3, { shift: [0, 14] });

  const right = vx + vw + pad, lowU = Math.min(...m.nodes.map(n => n.u), 1e9), topAll = Math.max(rackTop + 0.1, cabH + 0.1), zf = RD / 2 + 0.6;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.16 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(right / 2, -0.05, 0); floor.receiveShadow = true; world.add(floor);
  bounds = {
    all: new THREE.Box3(new THREE.Vector3(-pad, -0.1, -RD / 2), new THREE.Vector3(right, topAll, zf)),
    disk: new THREE.Box3(new THREE.Vector3(0, lowU < 1e9 ? BASE + (lowU - 2) * UH : 0, 0), new THREE.Vector3(rackW, rackTop + 0.1, RD / 2 + 0.3)),
    parts: new THREE.Box3(new THREE.Vector3(vx - 0.1, 0, RD / 2 - VD), new THREE.Vector3(right - 0.2, cabH + 0.1, RD / 2 + 0.3)),
  };
  sun.position.set(right / 2 - 5, 11, 9); sun.target.position.set(right / 2, 0, 0);
  const s = Math.max(right, topAll) * 0.65;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 0.5, far: 40 }); sun.shadow.camera.updateProjectionMatrix();
  paint();
}

// 선택에 따라 색을 칠한다 (파트를 고르면 나머지는 회색)
function paint() {
  const o = sel?.obj, k = o?.kind;
  const svcOn = s => !o || (k === 'part' ? o === s.part : k === 'service' ? o === s : k === 'vm' ? o.service === s : k !== 'minio');
  for (const s of model.services) {
    const on = svcOn(s), base = s.part.color, c = on ? base : tint(base, FADE);
    s.base.material = mat(c); s.lab.classList.toggle('faded', !on); s.cage.forEach(b => { b.material = mat(c); });
    s.wires.forEach(([w, up, solid]) => { w.material = !up ? mat(COLOR.off) : on && !solid ? flowMat(tint(base, 0.55), tint(base, 0)) : mat(c); });
    for (const v of s.vms) paintVm(v, base, on && !(k === 'vm' && o !== v));
  }
  const open = o?.kind === 'node' ? o : o?.kind === 'drive' ? o.node : null;
  for (const n of model.nodes) n.mesh.position.z = n === open ? 0.75 : 0;   // 고른 서버는 앞으로 뺀다
  for (const n of model.nodes) n.cables.forEach(c => { c.visible = n !== open; });
  world.updateMatrixWorld(true);
  renderer.shadowMap.needsUpdate = true;
  draw();
}

// ---------------- 카메라 ----------------
let fly = null;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const DIR = { all: [-0.05, 0.2, 1], disk: [0.12, 0.14, 1], parts: [-0.1, 0.16, 1], node: [0.25, 0.2, 1], vm: [-0.15, 0.25, 1] };
function frame(b, dir, instant) {
  const center = b.getCenter(new THREE.Vector3()), d = new THREE.Vector3(...dir).normalize();
  const cam = camera.clone(), v = new THREE.Vector3();
  const fits = dist => {
    cam.position.copy(center).addScaledVector(d, dist); cam.lookAt(center); cam.updateMatrixWorld(true);
    for (let i = 0; i < 8; i++) {
      v.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(cam);
      if (Math.abs(v.x) > 0.96 || Math.abs(v.y) > 0.92 || v.z > 1) return false;
    }
    return true;
  };
  let lo = 1, hi = 120;
  for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
  const to = center.clone().addScaledVector(d, hi);
  controls.maxDistance = 60;
  if (instant || reduce.matches) { camera.position.copy(to); controls.target.copy(center); controls.update(); draw(); return; }
  fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: to, t1: center, at: performance.now() }; draw();
}
function aim(instant) {
  const o = sel?.obj;
  const k = o?.kind;
  if (k === 'node' || k === 'drive') frame(new THREE.Box3().setFromObject((o.node || o).mesh).expandByVector(new THREE.Vector3(0.05, 0.3, 0)), DIR.node, instant);
  else if (k === 'vm' || k === 'service') {
    const b = new THREE.Box3().setFromObject((o.service || o).base); b.max.y += 0.85; b.min.y -= 0.15;
    frame(b.expandByVector(new THREE.Vector3(0.2, 0, 0.1)), DIR.vm, instant);
  } else if (k === 'minio') frame(bounds.disk, DIR.disk, instant);
  else if (k === 'part') frame(bounds.all, DIR.all, instant);
  else frame(bounds[view], DIR[view], instant);
}

// ---------------- 그리기 (바뀔 때만) ----------------
let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(tick); } }
function tick(now) {
  queued = false;
  if (fly) {
    const f = fly, a = Math.min(1, Math.max(0, (now - f.at) / 650)), e = 1 - Math.pow(1 - a, 3);
    camera.position.lerpVectors(f.p0, f.p1, e); controls.target.lerpVectors(f.t0, f.t1, e);
    if (a >= 1) fly = null;
    controls.update(); draw();
  }
  moveFlows(now);
  renderer.render(scene, camera);
  placeLabels();
}
function moveFlows(now) {
  const x = reduce.matches ? 0.3 : -(now / 1700) % 1;
  for (const m of flowMats.values()) m.map.offset.x = x;
  for (const b of bots) b.g.position.y = b.y + (reduce.matches ? 0 : Math.abs(Math.sin(now / 1000 / b.sec * Math.PI + b.phase)) * b.amp);
}
// 빛이 흐르는 동안에는 초당 30번만 그린다. 탭이 가려지면 쉰다
setInterval(() => {
  if (!model || !(flowMats.size + bots.length) || reduce.matches || document.hidden || queued) return;
  moveFlows(performance.now()); renderer.render(scene, camera);
}, 33);
const tmp = new THREE.Vector3();
function placeLabels() {
  const W = stage.clientWidth, H = stage.clientHeight, used = [];
  const hit = r => used.some(u => r.x < u.x + u.w + 4 && u.x < r.x + r.w + 4 && r.y < u.y + u.h + 3 && u.y < r.y + r.h + 3);
  for (const l of labels.slice().sort((a, b) => a.prio - b.prio)) {
    tmp.copy(l.pos).project(camera);
    const r = { x: (tmp.x + 1) / 2 * W - l.w / 2 + l.shift[0], y: (1 - tmp.y) / 2 * H - l.h / 2 + l.shift[1], w: l.w, h: l.h };
    let ok = tmp.z < 1 && Math.abs(tmp.x) < 1.02 && Math.abs(tmp.y) < 1.02;
    if (ok && l.half) ok = Math.abs(tmp.copy(l.pos).setX(l.pos.x + l.half).project(camera).x - (r.x + l.w / 2) / W * 2 + 1) * W >= l.w;
    if (ok && l.fixed) ok = !hit(r);
    else if (ok) {
      r.x = Math.min(W - r.w - 6, Math.max(6, r.x)); r.y = Math.min(H - r.h - 6, Math.max(6, r.y));
      const y0 = r.y;
      for (let k = 1; hit(r) && k <= 5; k++) r.y = y0 - k * 12;   // 겹치면 위로 피하고, 안 되면 숨긴다
      ok = !hit(r);
    }
    l.el.style.visibility = ok ? '' : 'hidden';
    if (ok) { used.push(r); l.el.style.transform = `translate(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px)`; }
  }
}
new ResizeObserver(() => {
  const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  if (model) aim(true);
}).observe(stage);

// ---------------- 선택 ----------------
const find = (kind, id) => ({ node: model.nodeOf, drive: model.driveOf, vm: model.vmOf, part: model.partOf, service: model.serviceOf }[kind]?.get(id)) || (kind === 'minio' ? { kind, id: 'all' } : null);
function show(instant) {
  panel.innerHTML = renderPanel(model, view, sel);
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === view));
  $('door').hidden = sel ? ['service', 'vm'].includes(sel.kind) : view === 'parts';
  paint(); aim(instant);
}
function saveHash() {
  const h = '#' + view + (sel ? `/${sel.kind}/${encodeURIComponent(sel.obj.id)}` : '');
  if (location.hash !== h) history.pushState(null, '', h);
}
function readHash() {
  const [v, kind, id] = location.hash.slice(1).split('/');
  view = ['all', 'disk', 'parts'].includes(v) ? v : 'all';
  const o = kind && find(kind, decodeURIComponent(id || ''));
  sel = o ? { kind, obj: o } : null;
}
function select(o) { sel = o && { kind: o.kind, obj: o }; saveHash(); show(); panel.scrollTop = 0; }
document.querySelectorAll('nav button').forEach(b => { b.onclick = () => { if (!model) return; view = b.dataset.view; select(null); }; });
panel.addEventListener('click', e => {
  if (e.target.closest('[data-back]')) return select(null);
  const b = e.target.closest('[data-kind]'); if (b) select(find(b.dataset.kind, b.dataset.id));
});
addEventListener('popstate', () => { if (model) { readHash(); show(); } });
addEventListener('keydown', e => { if (e.key === 'Escape' && sel) select(null); });

const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
function pick(e) {
  const r = canvas.getBoundingClientRect();
  mouse.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2);
  ray.setFromCamera(mouse, camera);
  return ray.intersectObjects(pickables, false)[0]?.object.userData.obj || null;
}
let down = null;
canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; tip.style.display = 'none'; });
canvas.addEventListener('pointerup', e => {
  if (!down || !model || e.button || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  const o = pick(e); if (o) select(o);
});
canvas.addEventListener('pointermove', e => {
  if (e.buttons || !model || e.pointerType === 'touch') return;
  const o = pick(e); canvas.style.cursor = o ? 'pointer' : 'grab';
  tip.style.display = o ? 'block' : 'none'; if (!o) return;
  tip.innerHTML = tipText(o, model);
  const r = stage.getBoundingClientRect();
  tip.style.left = Math.min(r.width - tip.offsetWidth - 8, e.clientX - r.left + 14) + 'px';
  tip.style.top = Math.min(r.height - tip.offsetHeight - 8, e.clientY - r.top + 16) + 'px';
});
canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; });

// ---------------- 데이터 읽기 ----------------
let lastRaw = '';
function freshness(error) {
  const el = $('fresh'), at = model?.updatedAt && new Date(model.updatedAt), valid = at && !isNaN(at);
  const when = valid ? at.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' 기준' : '기준 시각 없음';
  const stale = valid && !model.sample && Date.now() - at > STALE_MIN * 60000;
  el.className = error || stale ? 'bad' : '';
  el.textContent = error ? `상태를 읽지 못했습니다. ${when}` : (model.sample ? '샘플 데이터, ' : '') + when + (stale ? ', 갱신이 멈췄습니다' : '');
}
async function get(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url} (${r.status})`);
  const t = await r.text();
  try { return [t, JSON.parse(t)]; } catch (e) { throw new Error(`${url} 형식 오류: ${e.message}`); }
}
async function load() {
  try {
    const [[a, inv], [b, st]] = await Promise.all([get(INVENTORY_URL), get(STATUS_URL)]);
    if (a + b !== lastRaw) {
      const first = !model;
      const next = buildModel(inv, st); await loadIcons(next.services.map(x => x.icon));
      model = next; lastRaw = a + b;
      $('title').textContent = document.title = model.title;
      readHash(); build();
      if (first) show(true); else { panel.innerHTML = renderPanel(model, view, sel); }
    }
    freshness();
  } catch (e) {
    console.error(e);
    if (model) freshness(true);
    else panel.innerHTML = `<div class="err"><b>데이터를 불러오지 못했습니다</b><br>${esc(e.message)}</div>`;
  }
  setTimeout(load, REFRESH_SEC * 1000);
}
load();

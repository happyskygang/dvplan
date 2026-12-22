import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildModel, STATE } from './model.js';
import { renderPanel, tipText, esc, num } from './panel.js';

// ---------------- 사내에서 바꿀 만한 값 ----------------
const q = new URLSearchParams(location.search);
const INVENTORY_URL = q.get('inventory') || './infra/inventory.json';   // 구성 (가끔 바뀜)
const STATUS_URL = q.get('status') || './infra/status.json';            // 상태 (자주 바뀜)
const REFRESH_SEC = 30;
const STALE_MIN = 10;     // 상태가 이보다 오래되면 경고 (샘플 데이터는 제외)
const COLOR = {
  bg: 0xe6ebea, plate: 0xf1f4f3, frame: 0xc3ccca, node: 0x303b40, dim: 0xc9d1cf, pipe: 0x98a5a3,
  ok: 0x9fc0af, warn: 0xf0a21c, failed: 0xe02b20, healing: 0x2b83e0, off: 0x8b979a,
};

const $ = id => document.getElementById(id);
const stage = $('stage'), labelBox = $('labels'), tip = $('tip'), panel = $('panel');
let model = null, view = 'all', sel = null, world = null, pickables = [], labels = [], bounds = {};

// ---------------- 장면 ----------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c4c1, 2.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.7);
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
function nameplate(text) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = '#303b40'; g.fillRect(0, 0, 256, 96);
  g.fillStyle = '#ffffff'; g.font = '600 50px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 50, 240);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return new THREE.MeshBasicMaterial({ map: t });
}

// 크기 (장면 단위). 실제 비율보다 납작하게 해서 디스크가 잘 보이게 한다.
const RW = 1.24, RD = 1.2, RGAP = 0.14, UH = 0.115, BASE = 0.12, NW = 1.06, ND = 1.0;
const TANK_R = 0.62, TANK_H = 2.5, CELL = 0.42;

function label(cls, html, pos, prio, { obj, shift = [0, 0] } = {}) {
  const el = document.createElement(obj ? 'button' : 'div');
  el.className = 'lb ' + cls; el.innerHTML = html;
  if (obj) el.onclick = () => select(obj);
  labelBox.append(el);
  labels.push({ el, pos, prio, shift, w: el.offsetWidth, h: el.offsetHeight, isPin: cls.startsWith('pin') });
}

function build() {
  if (world) {
    scene.remove(world);
    world.traverse(o => { if (o.geometry && o.geometry !== BOX) o.geometry.dispose(); if (o.material?.map) { o.material.map.dispose(); o.material.dispose(); } });
  }
  world = new THREE.Group(); scene.add(world);
  pickables = []; labels = []; labelBox.textContent = '';
  const m = model;

  // 1) 베어메탈 랙
  const rackW = Math.max(1, m.racks.length) * (RW + RGAP) - RGAP;
  let rackTop = 0;
  m.racks.forEach((r, i) => {
    const g = new THREE.Group(); g.position.x = i * (RW + RGAP) + RW / 2; world.add(g);
    const H = BASE + r.units * UH + 0.08; rackTop = Math.max(rackTop, H);
    for (const x of [-1, 1]) box(g, 0.05, H, RD, x * (RW / 2 - 0.025), H / 2, 0, mat(COLOR.frame));
    box(g, RW, 0.06, RD, 0, H - 0.03, 0, mat(COLOR.frame));
    box(g, RW, BASE, RD, 0, BASE / 2, 0, mat(COLOR.frame));
    box(g, RW - 0.1, H - 0.1, 0.03, 0, H / 2, -RD / 2 + 0.02, mat(0xdfe5e3));
    label('box', `<b>${esc(r.name || r.id)}</b>`, new THREE.Vector3(g.position.x, H + 0.16, RD / 2), 5);
    for (const n of r.nodes) {
      const h = n.h * UH - 0.014, ng = new THREE.Group();
      ng.position.set(0, BASE + (n.u - 1 + n.h / 2) * UH, 0); g.add(ng); n.mesh = ng;
      box(ng, NW, h, ND, 0, 0, RD / 2 - ND / 2 - 0.05, mat(n.state === 'ok' ? COLOR.node : COLOR[n.state]), { obj: n });
      const fz = RD / 2 - 0.05;
      if (n.part) n.strip = box(ng, 0.035, h, 0.02, -NW / 2 + 0.0175, 0, fz + 0.01, mat(n.part.color), { cast: false });
      const ph = Math.min(h * 0.8, 0.085);
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(ph * 256 / 96, ph), nameplate(n.id));
      pl.position.set(-NW / 2 + 0.16, 0, fz + 0.003); ng.add(pl);
      if (n.drives.length) {
        const x0 = -NW / 2 + 0.29, w = (NW - 0.31) / Math.max(12, n.drives.length);
        for (const d of n.drives) {
          const bad = d.state !== 'ok';
          d.mesh = box(ng, w * 0.8, h * 0.82, bad ? 0.06 : 0.03, x0 + w * (d.slot - 0.5), 0, fz + (bad ? 0.03 : 0.015),
            mat(COLOR[d.state], bad ? { emissive: COLOR[d.state], emissiveIntensity: 0.35 } : {}), { obj: d, cast: bad });
          if (bad) label(`pin ${d.state}`, `${esc(n.id)} 슬롯 ${d.slot} ${STATE[d.state]}`, new THREE.Vector3(g.position.x + x0 + w * (d.slot - 0.5), ng.position.y + h / 2, fz + 0.05), d.state === 'failed' ? 0 : 1, { obj: d, shift: [0, -16] });
        }
      }
      if (n.state !== 'ok') label(`pin ${n.state}`, `${esc(n.id)} ${STATE[n.state]}`, new THREE.Vector3(g.position.x, ng.position.y + h / 2, fz), 0, { obj: n, shift: [0, -16] });
    }
  });
  const pad = 0.3, plateZ = RD / 2 + 0.55;
  box(world, rackW + pad * 2, 0.04, RD + 1.1, rackW / 2, -0.02, 0, mat(COLOR.plate), { cast: false });
  label('zone', '베어메탈 서버 (Kubernetes)', new THREE.Vector3(rackW / 2, 0, plateZ), 3, { shift: [0, 14] });

  // 2) MinIO 탱크: 전체 높이 = 쓸 수 있는 용량, 색 층 = 파트별 사용량
  const tx = rackW + 0.6 + TANK_R;
  const tank = new THREE.Group(); tank.position.x = tx; world.add(tank);
  const cap = Math.max(m.usableTB, m.usedTB, 1);
  let y = 0.06;
  const cyl = (r, h, yy, mm, obj) => {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 48), mm); c.position.y = yy + h / 2; c.castShadow = c.receiveShadow = true;
    c.userData.obj = obj; pickables.push(c); tank.add(c); return c;
  };
  const minio = { kind: 'minio', id: 'all' };
  cyl(TANK_R + 0.08, 0.06, 0, mat(COLOR.frame), minio);
  for (const p of m.parts) {
    const h = p.usedTB / cap * TANK_H;
    if (h > 0) { p.layer = cyl(TANK_R - 0.03, h, y, mat(p.color), p); y += h; } else p.layer = null;
  }
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(TANK_R, TANK_R, TANK_H, 48, 1, true), mat(0xffffff, { transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }));
  glass.position.y = 0.06 + TANK_H / 2; glass.userData.obj = minio; pickables.push(glass); tank.add(glass);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(TANK_R, 0.018, 8, 64), mat(COLOR.pipe)); rim.rotation.x = Math.PI / 2; rim.position.y = 0.06 + TANK_H; tank.add(rim);
  label('box', `<b>MinIO</b>${num(m.usedTB)} / ${num(m.usableTB)}TB`, new THREE.Vector3(tx, TANK_H + 0.2, 0), 2);
  if (m.sets.length) box(world, tx - rackW, 0.03, 0.16, (rackW + tx) / 2, 0.02, 0, mat(COLOR.pipe), { cast: false });

  // 3) 파트별 VM 구역: 위아래 두 줄, 기둥 높이 = vCPU
  const maxVm = Math.max(1, ...m.parts.map(p => p.vms.length));
  const cols = Math.ceil(Math.sqrt(maxVm)), rows = Math.ceil(maxVm / cols);
  const iw = Math.max(1.4, cols * CELL + 0.2), id = rows * CELL + 0.3, corridor = 1.0, igap = 0.2;
  const perRow = Math.ceil(m.parts.length / 2), vx = tx + TANK_R + 0.6;
  const maxCpu = Math.max(1, ...m.vms.map(v => v.vcpu || 0)), maxUse = Math.max(1, ...m.parts.map(p => p.usedTB));
  const vw = Math.max(1, perRow) * (iw + igap) - igap, vd = id * 2 + corridor;
  box(world, vw + pad * 2, 0.04, vd + 1.1, vx + vw / 2, -0.02, 0.25, mat(COLOR.plate), { cast: false });
  label('zone', '파트별 VM', new THREE.Vector3(vx + vw / 2, 0, vd / 2 + 0.7), 3, { shift: [0, 12] });
  // 통로 안의 선 순서: 뒤쪽 가까운 파트 … 앞쪽 가까운 파트 (서로 겹치지 않는다)
  const place = m.parts.map((p, i) => ({ p, col: i % perRow, front: i >= perRow }));
  const lanes = [...place.filter(a => !a.front).sort((a, b) => a.col - b.col), ...place.filter(a => a.front).sort((a, b) => b.col - a.col)];
  for (const a of place) {
    const { p } = a, cx = vx + a.col * (iw + igap) + iw / 2, cz = (a.front ? 1 : -1) * (corridor / 2 + id / 2);
    p.meshes = [];
    p.base = box(world, iw, 0.07, id, cx, 0.035, cz, mat(new THREE.Color(p.color).lerp(new THREE.Color(0xffffff), 0.62).getHex()), { obj: p });
    const n = p.vms.length, c = Math.min(cols, n), rr = Math.ceil(n / cols);
    // 높은 기둥을 뒤쪽에 두어 앞에서 다 보이게
    p.vms.slice().sort((u, v) => (v.vcpu || 0) - (u.vcpu || 0)).forEach((v, k) => {
      const h = 0.1 + (v.vcpu || 0) / maxCpu * 0.85;
      v.mesh = box(world, 0.29, h, 0.29, cx + (k % cols - (c - 1) / 2) * CELL, 0.07 + h / 2, cz + (Math.floor(k / cols) - (rr - 1) / 2) * CELL, mat(p.color), { obj: v });
      if (v.state !== 'ok') label(`pin ${v.state}`, `${esc(v.id)} ${STATE[v.state]}`, new THREE.Vector3(v.mesh.position.x, h + 0.1, v.mesh.position.z), 4, { obj: v, shift: [0, -14] });
    });
    label('box', `<b style="color:${esc(p.color)}">${esc(p.name)}</b>VM ${n}대, ${num(p.usedTB)}TB`, a.front ? new THREE.Vector3(cx, 0.05, cz + id / 2) : new THREE.Vector3(cx, 1.05, cz - id / 2), 2, { shift: [0, a.front ? 8 : -22] });
    if (p.usedTB > 0) {
      const w = 0.03 + p.usedTB / maxUse * 0.12, li = lanes.indexOf(a), lz = (li - (lanes.length - 1) / 2) * (corridor - 0.2) / Math.max(1, lanes.length - 1);
      const ez = (a.front ? 1 : -1) * corridor / 2;
      p.pipes = [box(world, cx - tx + w / 2, 0.03, w, (tx + cx + w / 2) / 2, 0.02, lz, mat(p.color), { cast: false }),
        box(world, w, 0.03, Math.abs(ez - lz), cx, 0.02, (ez + lz) / 2, mat(p.color), { cast: false })];
    } else p.pipes = [];
  }

  const right = vx + vw + pad;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.16 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(right / 2, -0.05, 0); floor.receiveShadow = true; world.add(floor);
  bounds = {
    all: new THREE.Box3(new THREE.Vector3(-pad, 0, -vd / 2), new THREE.Vector3(right, rackTop + 0.35, vd / 2 + 0.85)),
    disk: new THREE.Box3(new THREE.Vector3(0, 0, -RD / 2), new THREE.Vector3(rackW, rackTop + 0.25, RD / 2 + 0.3)),
    parts: new THREE.Box3(new THREE.Vector3(tx - TANK_R, 0, -vd / 2), new THREE.Vector3(right, TANK_H + 0.3, vd / 2 + 0.85)),
  };
  sun.position.set(right / 2 - 5, 11, 9); sun.target.position.set(right / 2, 0, 0);
  const s = Math.max(right, rackTop, vd) * 0.65;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 0.5, far: 40 }); sun.shadow.camera.updateProjectionMatrix();
  paint();
}

// 선택에 따라 색을 칠한다 (파트를 고르면 나머지는 회색)
function paint() {
  const o = sel?.obj, focus = o?.kind === 'part' ? o : o?.kind === 'vm' ? o.part : null;
  for (const p of model.parts) {
    const c = !focus || focus === p ? p.color : COLOR.dim;
    if (p.layer) p.layer.material = mat(c);
    p.pipes.forEach(b => { b.material = mat(c); });
    for (const v of p.vms) v.mesh.material = v.state === 'off' ? mat(COLOR.off, { transparent: true, opacity: 0.45 })
      : v.state !== 'ok' ? mat(COLOR[v.state]) : mat(o?.kind === 'vm' && o !== v ? COLOR.dim : c);
  }
  const open = o?.kind === 'node' ? o : o?.kind === 'drive' ? o.node : null;
  for (const n of model.nodes) n.mesh.position.z = n === open ? 0.3 : 0;   // 고른 서버는 앞으로 뺀다
  world.updateMatrixWorld(true);
  draw();
}

// ---------------- 카메라 ----------------
let fly = null;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const DIR = { all: [0.04, 0.6, 1], disk: [0.12, 0.14, 1], parts: [0.05, 0.75, 1], node: [0.25, 0.2, 1], vm: [0.2, 0.7, 1] };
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
  if (o?.kind === 'node' || o?.kind === 'drive') frame(new THREE.Box3().setFromObject((o.node || o).mesh).expandByVector(new THREE.Vector3(0.05, 0.3, 0)), DIR.node, instant);
  else if (o?.kind === 'vm') frame(new THREE.Box3().setFromObject(o.part.base).expandByScalar(0.5), DIR.vm, instant);
  else if (o) frame(bounds.parts, DIR.parts, instant);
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
  renderer.render(scene, camera);
  placeLabels();
}
const tmp = new THREE.Vector3();
function placeLabels() {
  const W = stage.clientWidth, H = stage.clientHeight, used = [];
  const hit = r => used.some(u => r.x < u.x + u.w + 4 && u.x < r.x + r.w + 4 && r.y < u.y + u.h + 3 && u.y < r.y + r.h + 3);
  for (const l of labels.slice().sort((a, b) => a.prio - b.prio)) {
    tmp.copy(l.pos).project(camera);
    const r = { x: (tmp.x + 1) / 2 * W - l.w / 2 + l.shift[0], y: (1 - tmp.y) / 2 * H - l.h / 2 + l.shift[1], w: l.w, h: l.h };
    let ok = tmp.z < 1 && Math.abs(tmp.x) < 1.02 && Math.abs(tmp.y) < 1.02;
    if (ok) {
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
const find = (kind, id) => ({ node: model.nodeOf, drive: model.driveOf, vm: model.vmOf, part: model.partOf }[kind]?.get(id)) || (kind === 'minio' ? { kind, id: 'all' } : null);
function show(instant) {
  panel.innerHTML = renderPanel(model, view, sel);
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === view));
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
  const hits = ray.intersectObjects(pickables, false).map(h => h.object.userData.obj);
  // 유리(빈 공간)보다 그 안의 색 층을 먼저 고른다
  return (hits[0]?.kind === 'minio' && hits.find(o => o.kind === 'part' && o.layer)) || hits[0] || null;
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
      model = buildModel(inv, st); lastRaw = a + b;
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

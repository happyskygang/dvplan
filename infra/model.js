// 구성(inventory.json) + 상태(status.json) → 화면이 쓰는 모델. 화면 코드와 분리해 두었다.
export const STATE = {
  ok: '정상', warn: '주의', failed: '고장', healing: '복구 중', off: '꺼짐',
};
const SEVERITY = { failed: 0, warn: 1, healing: 2, off: 3 };

// 세트가 몇 개까지 잃어도 쓰기가 되는지. MinIO 쓰기 정족수 = 데이터 수 (패리티가 절반이면 +1)
export function writeTolerance(size, parity) {
  const data = size - parity;
  return size - (data === parity ? data + 1 : data);
}

export function buildModel(inv, st) {
  const errors = [...(st.problems || [])].map(String);   // sync.py가 찾은 확인할 항목
  const sNodes = st.nodes || {}, sDrives = st.drives || {}, sVms = st.vms || {}, sBuckets = st.buckets || {};
  const state = (v, where) => {
    if (v == null) return 'ok';
    if (STATE[v]) return v;
    errors.push(`${where}: 알 수 없는 상태 "${v}"`); return 'warn';
  };

  const parts = (inv.parts || []).map(p => ({ kind: 'part', ...p, vms: [], buckets: [], nodes: [], services: [] }));
  const partOf = new Map(parts.map(p => [p.id, p]));
  const racks = (inv.racks || []).map(r => ({ units: 42, ...r, nodes: [] }));
  const rackOf = new Map(racks.map(r => [r.id, r]));

  const nodes = [];
  for (const n of inv.nodes || []) {
    const rack = rackOf.get(n.rack);
    if (!rack) { errors.push(`서버 ${n.id}: 랙 "${n.rack}"이 없습니다`); continue; }
    const h = n.h || 1;
    if (!(n.u >= 1 && n.u + h - 1 <= rack.units)) errors.push(`서버 ${n.id}: U${n.u} 위치가 랙 범위를 벗어납니다`);
    const clash = rack.nodes.find(o => n.u < o.u + o.h && o.u < n.u + h);
    if (clash) errors.push(`서버 ${n.id}: ${clash.id}와 같은 자리에 있습니다`);
    const node = { kind: 'node', ...n, h, rack, part: partOf.get(n.owner), workloads: n.workloads || [], ...sNodes[n.id], drives: [] };
    node.state = state(sNodes[n.id]?.state, `서버 ${n.id}`);
    const d = n.drives;
    for (let i = 1; d && i <= d.count; i++) {
      const key = `${n.id}/${i}`, s = sDrives[key] || {};
      node.drives.push({ kind: 'drive', id: key, slot: i, node, model: d.model, sizeTB: d.sizeTB, ...s, state: state(s.state, `디스크 ${key}`), set: null });
    }
    rack.nodes.push(node); nodes.push(node);
    if (node.part) node.part.nodes.push(node);
    else if (n.owner) errors.push(`서버 ${n.id}: 파트 "${n.owner}"가 없습니다`);
  }
  const nodeOf = new Map(nodes.map(n => [n.id, n]));
  const drives = nodes.flatMap(n => n.drives);
  const driveOf = new Map(drives.map(d => [d.id, d]));
  for (const k of Object.keys(sDrives)) if (!driveOf.has(k)) errors.push(`status.json: 디스크 ${k}가 구성에 없습니다`);

  // MinIO 이레이저 세트: 슬롯 순으로 서버를 돌며 채운다.
  // 실제 배치와 다르면 status.json의 drives["서버/슬롯"].setIndex(0부터)로 지정한다.
  const sets = [];
  for (const pool of inv.minio?.pools || []) {
    const pn = pool.nodes.map(id => nodeOf.get(id) || void errors.push(`MinIO ${pool.name}: 서버 ${id}가 없습니다`)).filter(Boolean);
    pn.forEach(n => { n.minio = true; });
    const list = pn.flatMap(n => n.drives).sort((a, b) => a.slot - b.slot || pn.indexOf(a.node) - pn.indexOf(b.node));
    if (list.length % pool.setSize) errors.push(`MinIO ${pool.name}: 디스크 ${list.length}개가 세트 크기 ${pool.setSize}로 나누어지지 않습니다`);
    const own = Array.from({ length: Math.ceil(list.length / pool.setSize) }, (_, i) => ({ name: `${pool.name} 세트 ${i + 1}`, size: pool.setSize, parity: pool.parity, drives: [] }));
    list.forEach((d, i) => {
      const s = own[d.setIndex ?? Math.floor(i / pool.setSize)];
      if (!s) { errors.push(`디스크 ${d.id}: 세트 번호 ${d.setIndex}가 없습니다`); return; }
      s.drives.push(d); d.set = s;
    });
    sets.push(...own);
  }
  const lost = d => d.state === 'failed' || d.state === 'healing' || d.state === 'off' || d.node.state === 'failed' || d.node.state === 'off';
  for (const s of sets) {
    s.lost = s.drives.filter(lost).length;
    s.left = writeTolerance(s.size, s.parity) - s.lost;   // 앞으로 더 잃어도 되는 수
    s.usableTB = s.drives.reduce((a, d) => a + (d.sizeTB || 0), 0) * (s.size - s.parity) / s.size;
  }

  const buckets = [];
  for (const b of inv.minio?.buckets || []) {
    const part = partOf.get(b.part);
    if (!part) { errors.push(`버킷 ${b.name}: 파트 "${b.part}"가 없습니다`); continue; }
    const o = { ...b, usedTB: 0, ...sBuckets[b.name], part };
    part.buckets.push(o); buckets.push(o);
  }
  // VM 위의 서비스 (GitHub, CI 등). cluster가 "k8s"면 VM을 k8s로 묶은 것
  const services = [];
  for (const s of inv.services || []) {
    const part = partOf.get(s.part);
    if (!part) { errors.push(`서비스 ${s.name}: 파트 "${s.part}"가 없습니다`); continue; }
    const o = { kind: 'service', ...s, part, vms: [] };
    services.push(o); part.services.push(o);
  }
  const serviceOf = new Map(services.map(s => [s.id, s]));
  const vms = [], target = inv.vmTargetPct ?? 50;
  for (const v of inv.vms || []) {
    const service = serviceOf.get(v.service);
    if (!service) { errors.push(`VM ${v.id}: 서비스 "${v.service}"가 없습니다`); continue; }
    const part = service.part;
    const o = { kind: 'vm', ...v, ...sVms[v.id], service, part, state: state(sVms[v.id]?.state, `VM ${v.id}`) };
o.measured = o.state !== 'off' && o.cpuPct != null && o.memPct != null;
    o.low = o.measured && o.cpuPct < target && o.memPct < target;   // CPU와 메모리 모두 권장 사용률 미만
    service.vms.push(o); part.vms.push(o); vms.push(o);
  }
  // 서비스 안의 VM 연결 (복제, DB 연결 등). 한쪽이 꺼지거나 고장이면 끊긴 것으로 본다
  const down = v => v.state === 'off' || v.state === 'failed';
  for (const s of services) {
    s.links = (s.links || []).flatMap(l => {
      const a = s.vms.find(v => v.id === l.from), b = s.vms.find(v => v.id === l.to);
      if (!a || !b) { errors.push(`서비스 ${s.name}: 연결 ${l.from} → ${l.to}의 VM이 없습니다`); return []; }
      return [{ from: a, to: b, label: l.label || '', up: !down(a) && !down(b) }];
    });
    for (const v of s.vms) { v.down = down(v); v.control = v.control ?? /제어|control|master/i.test(v.role || ''); }
  }
  const sum = (a, k) => a.reduce((t, x) => t + (x[k] || 0), 0);
  // 평균 사용률은 VM 크기로 가중한다 (큰 VM이 더 크게 반영)
  for (const s of services) {
    const on = s.vms.filter(v => v.measured), avg = (pct, size) => on.length ? on.reduce((t, v) => t + v[pct] * (v[size] || 1), 0) / on.reduce((t, v) => t + (v[size] || 1), 0) : null;
    s.cpuPct = avg('cpuPct', 'vcpu'); s.memPct = avg('memPct', 'memGB');
  }
  for (const p of [...parts, ...services]) { p.vcpu = sum(p.vms, 'vcpu'); p.memGB = sum(p.vms, 'memGB'); }
  for (const p of parts) p.usedTB = sum(p.buckets, 'usedTB');

  const issues = [...nodes, ...drives, ...vms].filter(x => x.state !== 'ok').sort((a, b) => SEVERITY[a.state] - SEVERITY[b.state]);
  return {
    title: inv.title || '인프라 구성 현황', sample: !!inv.sample, updatedAt: st.updatedAt, errors,
    target, parts, racks, nodes, drives, vms, buckets, sets, issues, nodeOf, driveOf, partOf, services, serviceOf,
    minioPart: partOf.get(inv.minio?.part), minioNodes: nodes.filter(n => n.minio),
    vmOf: new Map(vms.map(v => [v.id, v])),
    usableTB: sum(sets, 'usableTB'), usedTB: sum(buckets, 'usedTB'),
    minLeft: sets.length ? Math.min(...sets.map(s => s.left)) : null,
  };
}

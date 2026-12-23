// 오른쪽 설명 패널. 모델을 받아 HTML 문자열을 돌려준다.
import { STATE } from './model.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: d });
const st = s => `<span class="st ${s}">${STATE[s]}</span>`;
const sw = p => `<span class="sw" style="background:${esc(p.color)}"></span>`;
const go = (kind, id) => `data-kind="${kind}" data-id="${esc(id)}"`;
const mem = gb => gb >= 1024 ? `${num(gb / 1024, 1)}TB` : `${num(gb)}GB`;
const bar = (pct, color = 'var(--ink)') => `<div class="bar"><i style="width:${Math.min(100, Math.max(0, pct || 0))}%;background:${esc(color)}"></i></div>`;
// 사용률 게이지. 세로 눈금이 권장 사용률이다
let target = 50;
const gauge = (name, pct) => pct == null ? '' : `<span class="g${pct < target ? ' low' : ''}"><span>${name}</span><span class="gb" style="--t:${target}%"><i style="width:${Math.min(100, Math.max(0, pct))}%"></i></span><span>${num(pct)}%</span></span>`;
const gauges = o => gauge('CPU', o.cpuPct) + gauge('메모리', o.memPct);
// 서비스 로고: infra/icons/<이름>.svg
export const iconUrl = n => /^[a-z0-9-]+$/i.test(n || '') ? `./infra/icons/${n}.svg` : null;
export const logo = n => iconUrl(n) ? `<img class="logo" src="${iconUrl(n)}" alt="">` : '';
const dl = rows => `<dl>${rows.filter(r => r[1] != null && r[1] !== '').map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const back = '<button class="back" data-back>← 돌아가기</button>';

export const place = d => `${d.node.rack.name || d.node.rack.id}, ${d.node.id}, 슬롯 ${d.slot}`;

function issueRow(x) {
  const where = x.kind === 'drive' ? place(x) : x.kind === 'node' ? `${x.rack.name || x.rack.id}, ${x.id}` : `${x.service.name}, ${x.id}`;
  const what = { drive: 'NVMe', node: '서버', vm: 'VM' }[x.kind];
  return `<button class="row" ${go(x.kind, x.id)}><span class="hd"><span>${esc(where)}</span><span class="r">${what} ${st(x.state)}</span></span>
    ${x.reason || x.purpose || x.role ? `<span class="s">${esc(x.reason || x.purpose || x.role)}</span>` : ''}</button>`;
}
const issueList = list => list.length ? list.map(issueRow).join('') : '<p>확인할 것이 없습니다.</p>';

export function safety(m) {
  if (m.minLeft == null) return '';
  if (m.minLeft < 0) return '고장 난 디스크가 허용 범위를 넘어 MinIO 쓰기가 막혔을 수 있습니다.';
  if (m.minLeft === 0) return '디스크가 하나 더 고장 나면 MinIO 쓰기가 멈춥니다.';
  return `같은 세트에서 디스크가 ${m.minLeft}개 더 고장 나도 MinIO는 계속 동작합니다.`;
}
function headline(m) {
  const d = m.issues.filter(x => x.kind === 'drive'), n = m.issues.filter(x => x.kind === 'node');
  const t = [n.length && `서버 ${n.length}대`, d.length && `디스크 ${d.length}개`].filter(Boolean).join(', ');
  return t ? `${t} 확인 필요` : '서버와 디스크 모두 정상';
}
function partRow(p, m) {
  const max = Math.max(...m.parts.map(x => x.usedTB), 1);
  return `<button class="row" ${go('part', p.id)}><span class="hd"><span>${sw(p)}${esc(p.name)}</span><span class="r">MinIO ${num(p.usedTB, 1)}TB</span></span>
    ${bar(p.usedTB / max * 100, p.color)}<span class="s">VM ${p.vms.length}대, vCPU ${num(p.vcpu)}, 메모리 ${mem(p.memGB)}</span></button>`;
}
// 서비스마다 어디에서 돌아가는지 한 줄로
function serviceRow(s, use) {
  const bad = s.vms.filter(v => v.state !== 'ok').length;
  return `<button class="row" ${go('service', s.id)}><span class="hd"><span>${s.icon ? logo(s.icon) : sw(s.part)}${esc(s.name)}</span><span class="r">VM ${s.vms.length}대${s.cluster ? `, ${esc(s.cluster)}` : ''}</span></span>
    <span class="s">${esc(s.purpose)}, ${esc(s.part.name)}</span>${bad ? ` <span class="s st warn">${bad}대 확인 필요</span>` : ''}${use === true ? gauges(s) : ''}</button>`;
}
function minioRow(m) {
  if (!m.minioNodes.length) return '';
  const p = m.minioPart;
  return `<button class="row" ${go('minio', 'all')}><span class="hd"><span>${logo('minio')}MinIO</span><span class="r">베어메탈 ${m.minioNodes.length}대, k8s</span></span>
    <span class="s">오브젝트 저장소${p ? `, ${esc(p.name)}` : ''}</span></button>`;
}
function capacity(m) {
  return `<button class="row" ${go('minio', 'all')}><span class="hd"><span>MinIO 저장 용량</span><span class="r">${num(m.usedTB)} / ${num(m.usableTB)}TB</span></span>
    <div class="bar">${m.parts.map(p => `<i style="width:${m.usableTB ? p.usedTB / m.usableTB * 100 : 0}%;background:${esc(p.color)}"></i>`).join('')}</div>
    <span class="s">남은 용량 ${num(m.usableTB - m.usedTB)}TB</span></button>`;
}

const VIEWS = {
  all: m => `<h2>${headline(m)}</h2><p>${safety(m)}</p>
    <h3>확인할 것</h3>${issueList(m.issues)}
    <h3>서비스</h3>${minioRow(m)}${m.services.map(x => serviceRow(x)).join('')}
    <h3>MinIO를 누가 쓰나</h3>${capacity(m)}
    <h3>파트별 사용</h3>${m.parts.map(p => partRow(p, m)).join('')}`,
  disk: m => {
    const cnt = s => m.drives.filter(d => d.state === s).length;
    return `<h2>${headline(m)}</h2><p>${safety(m)}</p>
    ${dl([['전체 NVMe', `${num(m.drives.length)}개`], ...['ok', 'warn', 'failed', 'healing'].map(s => [STATE[s], `<span class="st ${s}">${cnt(s)}개</span>`])])}
    <h3>확인할 디스크</h3>${issueList(m.issues.filter(x => x.kind !== 'vm'))}
    <h3>MinIO 이레이저 세트</h3><p>데이터를 나눠 저장하는 디스크 묶음입니다.</p>
    ${m.sets.map(s => `<div class="row"><span class="hd"><span>${esc(s.name)}</span><span class="r">${s.left < 0 ? '<span class="st failed">허용 범위 초과</span>' : s.left === 0 ? '<span class="st failed">여유 없음</span>' : `${s.left}개 더 고장 나도 동작`}</span></span>
      <span class="cells">${s.drives.map(d => `<button class="c ${d.state}" ${go('drive', d.id)} title="${esc(place(d))}, ${STATE[d.state]}" aria-label="${esc(place(d))}, ${STATE[d.state]}"></button>`).join('')}</span></div>`).join('')}`;
  },
  parts: m => {
    const on = m.vms.filter(v => v.measured), low = on.filter(v => v.low), ok = k => on.filter(v => v[k] >= m.target).length;
    return `<h2>서비스 ${m.services.length}개가 VM ${m.vms.length}대에서 동작</h2><p>받침의 게이지가 사용률입니다. 권장 기준인 ${num(m.target)}% 이상이면 초록, 미만이면 주황입니다.</p>
    ${dl([[`CPU ${num(m.target)}% 이상`, `${on.length}대 중 ${ok('cpuPct')}대`], [`메모리 ${num(m.target)}% 이상`, `${on.length}대 중 ${ok('memPct')}대`]])}
    ${m.services.map(x => serviceRow(x, true)).join('')}
    ${low.length ? `<h3>CPU와 메모리 모두 ${num(m.target)}% 미만 (${low.length}대)</h3>${low.map(vmRow).join('')}` : ''}
    <h3>파트별 사용</h3>${m.parts.map(p => partRow(p, m)).join('')}`;
  },
};
function vmRow(v) {
  const use = v.state !== 'ok' ? st(v.state) : '';
  return `<button class="row" ${go('vm', v.id)}><span class="hd"><span>${esc(v.id)}</span><span class="r">${use}</span></span><span class="s">${v.role ? `${esc(v.role)}, ` : ''}vCPU ${num(v.vcpu)}, 메모리 ${mem(v.memGB)}</span>${v.measured ? gauges(v) : ''}</button>`;
}
const bucketRow = b => `<div class="row"><span class="hd"><span>${sw(b.part)}${esc(b.name)}</span><span class="r">${num(b.usedTB, 1)}${b.quotaTB ? ` / ${num(b.quotaTB)}` : ''}TB</span></span>
  ${b.quotaTB ? bar(b.usedTB / b.quotaTB * 100, b.part.color) : ''}<span class="s">${esc(b.purpose)}</span></div>`;

const DETAIL = {
  service: s => `<h2>${logo(s.icon)}${esc(s.name)}</h2><p>${esc(s.purpose)}</p>
    ${dl([['담당', `${sw(s.part)}${esc(s.part.name)}`], ['구성', s.cluster ? `VM ${s.vms.length}대를 ${esc(s.cluster)}로 묶음` : `VM ${s.vms.length}대`], ['vCPU', num(s.vcpu)], ['메모리', mem(s.memGB)], ['평균 사용률', s.cpuPct == null ? null : `CPU ${num(s.cpuPct)}%, 메모리 ${num(s.memPct)}%`], ['주소', esc(s.url)]])}
    ${s.links.length ? `<h3>연결</h3>${s.links.map(l => `<div class="row"><span class="hd"><span>${esc(l.from.id)} → ${esc(l.to.id)}</span><span class="r">${l.up ? esc(l.label) : '<span class="st failed">끊김</span>'}</span></span></div>`).join('')}` : ''}
    <h3>VM</h3>${s.vms.map(vmRow).join('')}
    <button class="row" ${go('part', s.part.id)}><span class="hd">${esc(s.part.name)} 전체 보기</span></button>`,
  part: (p, m) => {
    return `<h2>${sw(p)}${esc(p.name)}</h2>
    ${dl([['VM', `${p.vms.length}대`], ['vCPU', num(p.vcpu)], ['메모리', mem(p.memGB)], ['MinIO', `${num(p.usedTB, 1)}TB`], ['담당 서버', p.nodes.length ? `${p.nodes.length}대` : '']])}
    ${p.buckets.length ? `<h3>MinIO에 저장하는 것</h3>${p.buckets.map(bucketRow).join('')}` : ''}
    ${p.services.length || m.minioPart === p ? `<h3>맡고 있는 서비스</h3>${m.minioPart === p ? minioRow(m) : ''}${p.services.map(x => serviceRow(x)).join('')}` : ''}
    ${p.nodes.length ? `<h3>담당하는 베어메탈 서버</h3>${p.nodes.map(n => `<button class="row" ${go('node', n.id)}><span class="hd"><span>${esc(n.id)}</span><span class="r">${st(n.state)}</span></span><span class="s">${esc(n.purpose)}</span></button>`).join('')}` : ''}`;
  },
  node: (n, m, slot) => `<h2>${esc(n.id)}</h2><p>${esc(n.purpose)}</p>
    ${dl([['상태', st(n.state)], ['위치', `${esc(n.rack.name || n.rack.id)}, U${n.u}${n.h > 1 ? `~${n.u + n.h - 1}` : ''}`], ['역할', esc({ switch: '네트워크 스위치', 'control-plane': 'k8s 제어', worker: 'k8s 작업' }[n.role] || n.role)], ['담당', n.part && esc(n.part.name)], ['CPU', n.cpu && `${num(n.cpu)}코어`], ['메모리', n.memGB && mem(n.memGB)], ['실행 중', esc(n.workloads.join(', '))], ['메모', esc(n.reason)]])}
    ${n.drives.length ? `<h3>NVMe ${n.drives.length}개</h3>${slots(n, slot)}${n.drives.some(d => d.state !== 'ok') ? issueList(n.drives.filter(d => d.state !== 'ok')) : '<p>모두 정상입니다.</p>'}` : ''}`,
  drive: d => `<h2>슬롯 ${d.slot} NVMe, ${STATE[d.state]}</h2><p>${esc(d.reason)}</p>${slots(d.node, d.slot)}
    ${dl([['위치', esc(place(d)) + (d.slotGuess ? '<br>슬롯은 경로 번호로 추정한 값입니다. 교체 전에 시리얼을 확인하세요' : '')], ['시리얼', esc(d.serial)], ['모델', esc(d.model)], ['용량', d.sizeTB && `${num(d.sizeTB, 2)}TB`], ['수명 사용', d.wearPct != null && `${num(d.wearPct)}%`], ['온도', d.tempC != null && `${num(d.tempC)}°C`], ['MinIO 세트', d.set && esc(d.set.name)]].map(([k, v]) => [k, v || null]))}
    ${d.set ? `<p>${d.set.left > 0 ? `이 세트는 디스크가 ${d.set.left}개 더 고장 나도 계속 동작합니다.` : d.set.left === 0 ? '이 세트는 하나 더 고장 나면 쓰기가 멈춥니다.' : '이 세트는 허용 범위를 넘어 쓰기가 막혔을 수 있습니다.'}</p>` : ''}
    <button class="row" ${go('node', d.node.id)}><span class="hd">${esc(d.node.id)} 서버 보기</span></button>`,
  vm: v => `<h2>${esc(v.id)}</h2><p>${esc(v.service.name)}${v.role ? `, ${esc(v.role)}` : ''}</p>
    ${dl([['상태', st(v.state)], ['vCPU', num(v.vcpu)], ['메모리', mem(v.memGB)], ['디스크', v.diskGB && mem(v.diskGB)], ['호스트', esc(v.host)], ['메모', esc(v.reason)]])}
    ${v.measured ? gauges(v) : ''}
    ${v.low ? `<p>CPU와 메모리 모두 권장 기준 ${num(target)}%보다 낮습니다.</p>` : ''}
    <button class="row" ${go('service', v.service.id)}><span class="hd"><span>${sw(v.part)}${esc(v.service.name)} 전체 보기</span></span></button>`,
  minio: (_, m) => `<h2>${logo('minio')}MinIO</h2><p>베어메탈 서버 ${m.minioNodes.length}대의 NVMe ${num(m.sets.reduce((a, s) => a + s.drives.length, 0))}개를 묶은 저장소입니다. ${safety(m)}</p>${capacity(m)}
    <h3>버킷</h3>${m.buckets.slice().sort((a, b) => b.usedTB - a.usedTB).map(bucketRow).join('')}
    <h3>MinIO가 돌아가는 서버</h3>${m.minioNodes.map(n => `<button class="row" ${go('node', n.id)}><span class="hd"><span>${esc(n.id)}</span><span class="r">${esc(n.rack.name || n.rack.id)}, NVMe ${n.drives.length}개</span></span></button>`).join('')}`,
};
const slots = (n, cur) => `<div class="cells slots">${n.drives.map(d => `<button class="c ${d.state}" ${go('drive', d.id)} aria-current="${d.slot === cur}" aria-label="슬롯 ${d.slot}, ${STATE[d.state]}">${d.slot}</button>`).join('')}</div>`;

export function renderPanel(m, view, sel) {
  target = m.target;
  const err = m.errors.length ? `<div class="err"><b>확인할 항목</b><br>${m.errors.slice(0, 6).map(esc).join('<br>')}${m.errors.length > 6 ? `<br>외 ${m.errors.length - 6}건` : ''}</div>` : '';
  return err + (sel ? back + DETAIL[sel.kind](sel.obj, m) : VIEWS[view](m));
}
export function tipText(o, m) {
  if (o.kind === 'drive') return `${esc(place(o))}: ${STATE[o.state]}`;
  if (o.kind === 'node') return `${esc(o.id)}: ${esc(o.purpose)}`;
  if (o.kind === 'vm') return `${esc(o.id)}: ${esc(o.service.name)}${o.role ? ` ${esc(o.role)}` : ''}, vCPU ${num(o.vcpu)}`;
  if (o.kind === 'service') return `${esc(o.name)}: ${esc(o.part.name)}, VM ${o.vms.length}대`;
  if (o.kind === 'part') return `${esc(o.name)}: MinIO ${num(o.usedTB, 1)}TB`;
  return `MinIO: 남은 용량 ${num(m.usableTB - m.usedTB)}TB`;
}
export { esc, num };

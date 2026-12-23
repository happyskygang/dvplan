#!/usr/bin/env python3
"""표(data/*.csv)와 수집 파일(raw)을 합쳐 화면이 읽는 inventory.json, status.json을 만든다.

  python3 infra/sync/sync.py --raw ~/.infra-raw     합쳐서 infra/에 쓴다
  python3 infra/sync/sync.py --raw ... --check      검사만 하고 쓰지 않는다

규칙: 표에 적은 값이 우선이고, 칸을 비우면 수집한 값을 쓴다. 표에 오류가 있으면 아무것도 쓰지 않는다.
Python 3.8 이상, 추가 설치 없음. 형식 설명은 같은 폴더의 README.md.
"""
import argparse, csv, fnmatch, io, json, os, re, sys, tempfile
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
STALE_MIN = 10          # 수집 파일이 이보다 오래되면 화면에 알린다
WEAR_WARN = 90          # NVMe 수명 사용률이 이 값 이상이면 주의(%)
STATES = ('ok', 'warn', 'failed', 'healing', 'off')
ROLES = {'작업': 'worker', '제어': 'control-plane', '스위치': 'switch'}
TABLES = {
    'settings': ['항목', '값'],
    'parts': ['파트', '이름', '색'],
    'racks': ['랙', '이름', '높이U'],
    'servers': ['서버', '랙', 'U', '높이U', '역할', '파트', '용도', 'CPU', '메모리GB', '디스크수', '디스크모델', '디스크TB', 'MinIO풀', '워크로드', '별칭'],
    'drives': ['서버', '슬롯', '시리얼', '경로'],
    'pools': ['풀', '세트크기', '패리티'],
    'buckets': ['버킷', '파트', '용도', '쿼터TB'],
    'services': ['서비스', '이름', '파트', '용도', '로고', 'k8s', '연결'],
    'vms': ['VM', '개수', '서비스', '역할', 'vCPU', '메모리GB', '디스크GB', '로봇', '별칭'],
    'vm-site': ['항목', '값'],
}
errors, problems = [], []


# ---------------- 표 읽기 ----------------
class Row(dict):
    where = ''

    def num(self, key, need=False, lo=0, whole=True):
        v = self[key].replace(',', '')
        if not v:
            if need: errors.append(f'{self.where}: "{key}" 칸이 비어 있습니다')
            return None
        try:
            n = float(v)
            if n != n or n < lo or n == float('inf') or (whole and n != int(n)): raise ValueError
        except ValueError:
            errors.append(f'{self.where}: "{key}" 값 "{v}"이 올바르지 않습니다 ({lo} 이상의 {"정수" if whole else "숫자"})')
            return None
        return int(n) if n == int(n) else n

    def yes(self, key):
        return self[key].upper() in ('O', 'Y', 'YES', 'TRUE', '1', '예')

    def many(self, key):
        return [x.strip() for x in self[key].split(';') if x.strip()]


def decode(path):
    raw = path.read_bytes()
    try: return raw.decode('utf-8-sig')
    except UnicodeDecodeError: return raw.decode('cp949', 'replace')      # 한글 엑셀의 기본 CSV


def table(folder, name):
    path, cols = folder / f'{name}.csv', TABLES[name]
    if not path.exists():
        if name not in ('drives', 'pools', 'buckets', 'vm-site'): errors.append(f'{name}.csv 파일이 없습니다')
        return []
    text = decode(path)
    reader = csv.reader(io.StringIO(text, newline=''))
    head = [h.strip() for h in next(reader, [])]
    missing = [c for c in cols if c not in head]
    if missing:
        errors.append(f'{name}.csv: 제목 줄에 {", ".join(missing)} 칸이 없습니다'); return []
    rows, seen = [], {}
    for cells in reader:
        if not any(c.strip() for c in cells) or cells[0].strip().startswith('#'): continue
        row = Row({h: (cells[i].strip() if i < len(cells) else '') for i, h in enumerate(head)})
        row.where = f'{name}.csv {reader.line_num}번째 줄'
        key = (row['서버'], row['슬롯']) if name == 'drives' else row[cols[0]]
        if not row[cols[0]]: errors.append(f'{row.where}: "{cols[0]}" 칸이 비어 있습니다'); continue
        if key in seen: errors.append(f'{row.where}: {row[cols[0]]}이(가) {seen[key]}번째 줄에도 있습니다'); continue
        seen[key] = reader.line_num
        rows.append(row)
    return rows


def ref(row, key, known, what):
    if row[key] and row[key] not in known: errors.append(f'{row.where}: {what} "{row[key]}"이(가) 없습니다')
    return row[key]


def put(d, **kw):
    """빈 값은 빼고 넣는다"""
    d.update({k: v for k, v in kw.items() if v not in (None, '', [], False)})
    return d


# ---------------- 수집 파일 읽기 ----------------
class Facts:
    def __init__(self):
        self.nodes, self.vms, self.buckets, self.pools = {}, {}, {}, {}
        self.drives = []            # 슬롯을 정하기 전의 디스크 정보
        self.complete, self.k8s, self.times = set(), set(), {}


def documents(text):
    """JSON 하나, 또는 여러 개가 이어진 파일"""
    dec, i, out = json.JSONDecoder(), 0, []
    while True:
        while i < len(text) and text[i].isspace(): i += 1
        if i >= len(text): return out
        o, i = dec.raw_decode(text, i); out.append(o)


def host(s):
    """https://minio-0.minio-hl.ns.svc:9000/data3 → minio-0.minio-hl.ns.svc"""
    s = re.sub(r'^\w+://', '', s or '').split('/')[0]
    return re.sub(r':\d+$', '', s)


def gib(q):
    m = re.match(r'^(\d+(?:\.\d+)?)([KMGT]i?)?$', str(q or ''))
    if not m: return None
    unit = {'': 1, 'K': 1e3, 'M': 1e6, 'G': 1e9, 'T': 1e12, 'Ki': 2**10, 'Mi': 2**20, 'Gi': 2**30, 'Ti': 2**40}
    return round(float(m[1]) * unit[m[2] or ''] / 2**30)


def read_k8s(f, docs, who):
    """kubectl get nodes,pods -A -o json"""
    items = [i for d in docs for i in d.get('items', [])]
    pods = {}
    for p in (i for i in items if i.get('kind') == 'Pod'):
        name, node = p['metadata']['name'], p.get('spec', {}).get('nodeName')
        if not node: continue
        who.pods[name] = node
        owner = (p['metadata'].get('ownerReferences') or [{}])[0]
        if owner.get('kind') == 'DaemonSet' or p['metadata'].get('namespace') == 'kube-system' or p.get('status', {}).get('phase') != 'Running': continue
        app = re.sub(r'-[a-z0-9]+$', '', owner['name']) if owner.get('kind') == 'ReplicaSet' else name
        if app not in pods.setdefault(node, []): pods[node].append(app)
    for n in (i for i in items if i.get('kind') == 'Node'):
        name, st = n['metadata']['name'], n.get('status', {})
        ready = next((c for c in st.get('conditions', []) if c.get('type') == 'Ready'), {})
        cap, cpu = st.get('capacity', {}), str(st.get('capacity', {}).get('cpu', ''))
        fact = put({}, cpu=int(cpu) if cpu.isdigit() else None, memGB=gib(cap.get('memory')), workloads=pods.get(name, [])[:8])
        if ready.get('status') != 'True': fact.update(state='failed', reason='k8s 노드 NotReady')
        elif n.get('spec', {}).get('unschedulable'): fact.update(state='warn', reason='k8s 배치 중지(cordon)')
        else: fact['state'] = 'ok'
        kind, key = who.find(name)
        if kind == 'node': merge(f.nodes, key, fact); f.k8s.add(key)
        elif kind == 'vm':
            fact['vcpu'] = fact.pop('cpu', None); fact.pop('workloads', None); merge(f.vms, key, put({}, **fact))
        else: who.unknown.setdefault('위치가 등록되지 않은 k8s 노드 (servers.csv 또는 vms.csv)', set()).add(name)


def read_minio(f, docs, who):
    """mc admin info --json <별칭>"""
    info = docs[0].get('info') or {}
    if docs[0].get('status') != 'success' or not info.get('servers'): raise ValueError(docs[0].get('error') or 'servers 항목이 없습니다')
    back = info.get('backend') or {}
    for i, size in enumerate(back.get('totalDrivesPerSet') or []):
        f.pools[i] = put({}, setSize=size); f.pools[i]['parity'] = back.get('standardSCParity')
    for s in info['servers']:
        down = s.get('state') not in ('online', 'ok')
        name = host(s.get('endpoint')); kind, key = who.find(name)
        if kind != 'node': who.unknown.setdefault('어느 서버인지 모르는 MinIO 주소 (servers.csv 별칭)', set()).add(name); continue
        if down: merge(f.nodes, key, {'state': 'failed', 'reason': f'MinIO 서버 {s.get("state") or "응답 없음"}'})
        for d in s.get('drives') or []:
            fact = {'state': 'ok'}
            if d.get('state') not in ('ok', None, ''): fact = {'state': 'failed', 'reason': f'MinIO 디스크 상태: {d["state"]}'}
            elif down: fact = {'state': 'failed', 'reason': 'MinIO 서버 응답 없음'}
            if d.get('healing'): fact = {'state': 'healing', 'reason': 'MinIO 데이터 복구 중'}
            size = d.get('totalspace')
            if d.get('set_index', -1) >= 0: fact['setIndex'] = d['set_index']
            path = d.get('path') or '/' + re.sub(r'^\w+://', '', d.get('endpoint', '')).partition('/')[2]
            f.drives.append((key, put({'path': path}, model=d.get('model'), sizeTB=round(size / 1e12, 2) if size else None, **{k: v for k, v in fact.items() if k != 'setIndex'}), fact.get('setIndex')))
        f.minio_nodes.add(key)


def read_smart(f, docs, who, name):
    """smartctl -a -j /dev/nvmeXn1 결과를 서버마다 이어 붙인 smart-<서버>.json"""
    kind, key = who.find(name)
    if kind != 'node': who.unknown.setdefault('어느 서버인지 모르는 smart 파일', set()).add(name); return
    for d in docs:
        log = d.get('nvme_smart_health_information_log')
        if not log: continue
        wear, bad = log.get('percentage_used'), []
        if log.get('critical_warning'): bad.append('NVMe 심각 경고')
        if log.get('media_errors'): bad.append(f'매체 오류 {log["media_errors"]}건')
        if (wear or 0) >= WEAR_WARN: bad.append(f'수명 {wear}% 사용')
        fact = {'state': 'warn' if bad else 'ok', 'serial': d.get('serial_number', ''), 'device': d.get('device', {}).get('name', '')}
        for k, v in (('reason', ', '.join(bad) or None), ('wearPct', wear), ('tempC', log.get('temperature')), ('model', d.get('model_name'))):
            if v is not None: fact[k] = v
        f.drives.append((key, fact, None))


def read_prom(f, docs, who, name):
    """Prometheus /api/v1/query 결과. prom-vm-cpu.json, prom-vm-mem.json (%), prom-bucket.json (바이트)"""
    if docs[0].get('status') != 'success': raise ValueError(docs[0].get('error') or 'Prometheus 조회 실패')
    for r in docs[0]['data']['result']:
        labels, v = r['metric'], float(r['value'][1])
        if v != v: continue
        if name == 'bucket':
            b = labels.get('bucket'); f.buckets[b] = {'usedTB': max(f.buckets.get(b, {}).get('usedTB', 0), round(v / 1e12, 3))}; continue
        inst = host(labels.get('nodename') or labels.get('instance')); kind, key = who.find(inst)
        if kind == 'vm': merge(f.vms, key, {'state': 'ok', 'cpuPct' if name == 'vm-cpu' else 'memPct': round(v)})
        elif not kind: who.unknown.setdefault('등록되지 않은 VM (vms.csv)', set()).add(inst)


VM_SITE = {'목록 위치': 'vms', '전체 개수': 'total', '이름': 'name', '상태': 'state', 'IP': 'ip', 'vCPU': 'vcpu', '메모리': 'memGB', '메모리 단위': 'GB',
           '디스크': 'diskGB', '디스크 단위': 'GB', '정상 상태값': 'ok;running', '꺼짐 상태값': 'off;stopped', '고장 상태값': 'failed;error'}


def dig(o, path):
    """'data.items' 또는 'spec.disks.0.size'처럼 점으로 이어 찾는다"""
    if isinstance(o, dict) and path in o: return o[path]
    for k in filter(None, path.split('.')):
        if isinstance(o, list) and k.isdigit() and int(k) < len(o): o = o[int(k)]
        elif isinstance(o, dict): o = o.get(k)
        else: return None
    return o


def read_vm_site(f, data, who, conf, live):
    """VM 사이트 목록. 필드 이름은 data/vm-site.csv에서 맞춘다. live가 아니면(손으로 받은 CSV) 상태는 쓰지 않는다"""
    c = {**VM_SITE, **conf}
    rows = data if isinstance(data, list) else dig(data, c['목록 위치'])
    if not isinstance(rows, list): raise ValueError(f'목록 위치 "{c["목록 위치"]}"에 VM 목록이 없습니다')
    names = [str(dig(v, c['이름']) or '').strip() for v in rows]
    if not any(names): raise ValueError(f'이름 항목 "{c["이름"]}"을 가진 VM이 없습니다')
    words = {w.strip().lower(): s for k, s in (('정상 상태값', 'ok'), ('꺼짐 상태값', 'off'), ('고장 상태값', 'failed')) for w in c[k].split(';') if w.strip()}

    def size(v, item):
        x = dig(v, c[item]) if c[item] else None
        m = re.match(r'^\s*([\d,]+(?:\.\d+)?)', str(x if x is not None else ''))
        if not m: return None
        div = {'TB': 1 / 1024, 'GB': 1, 'MB': 1024, 'KB': 1024**2, 'B': 1024**3}[c[item + ' 단위'].upper()] if item + ' 단위' in c else 1
        return round(float(m[1].replace(',', '')) / div) or None

    for v, name in zip(rows, names):
        if not name: continue
        kind, key = who.find(name)
        if kind != 'vm':
            if not kind: who.unknown.setdefault('등록되지 않은 VM (vms.csv)', set()).add(name)
            continue
        fact = put({}, vcpu=size(v, 'vCPU'), memGB=size(v, '메모리'), diskGB=size(v, '디스크'))
        word = str(dig(v, c['상태']) or '').strip() if live else ''
        if word:
            fact['state'] = words.get(word.lower(), 'warn')
            if word.lower() not in words: fact['reason'] = f'모르는 상태값 "{word}" (vm-site.csv에 등록)'
            elif fact['state'] != 'ok': fact['reason'] = f'VM 사이트 상태: {word}'
        merge(f.vms, key, fact)
        ips = dig(v, c['IP']) if c['IP'] else None
        for ip in ips if isinstance(ips, list) else re.split(r'[;,\s]+', str(ips or '')):
            ip = str(ip).strip()
            if ip and who.exact.setdefault(ip, ('vm', key)) != ('vm', key): problems.append(f'IP {ip}을 {key}와(과) {who.exact[ip][1]}이(가) 함께 쓰고 있습니다')
    total = dig(data, c['전체 개수']) if isinstance(data, dict) and c['전체 개수'] else None
    if str(total or '').isdigit() and int(total) > len(rows): problems.append(f'VM 사이트 목록 {total}대 중 {len(rows)}대만 받았습니다. 한 번에 받는 개수를 늘려 주세요')
    else: f.complete.add('vms')


def read_facts(f, docs, who):
    """직접 만든 수집기용 공통 형식: *.facts.json"""
    d = docs[0]
    if d.get('schema') != 'infra-facts/1': raise ValueError('"schema": "infra-facts/1"이 없습니다')
    f.complete |= set(d.get('complete') or [])
    for group, kind0 in (('nodes', 'node'), ('vms', 'vm')):
        for name, fact in (d.get(group) or {}).items():
            check_state(fact, name); kind, key = who.find(name)
            if kind == kind0: merge(getattr(f, group), key, fact)
            else: who.unknown.setdefault(f'등록되지 않은 {"서버 (servers.csv)" if kind0 == "node" else "VM (vms.csv)"}', set()).add(name)
    for name, fact in (d.get('drives') or {}).items():
        check_state(fact, name); server, _, slot = name.rpartition('/'); kind, key = who.find(server)
        if kind == 'node' and slot.isdigit(): f.drives.append((key, {**fact, 'slot': int(slot)}, fact.get('setIndex')))
        else: who.unknown.setdefault('등록되지 않은 디스크', set()).add(name)
    f.buckets.update(d.get('buckets') or {})
    return d.get('collectedAt')


def check_state(fact, name):
    if fact.get('state', 'ok') not in STATES: raise ValueError(f'{name}의 state "{fact["state"]}"은(는) {", ".join(STATES)} 중 하나여야 합니다')


RANK = {s: i for i, s in enumerate(('ok', 'warn', 'healing', 'off', 'failed'))}


def merge(group, key, fact):
    """여러 곳에서 같은 대상을 말하면 더 나쁜 상태를 남긴다"""
    old = group.setdefault(key, {})
    worse = RANK[fact.get('state', 'ok')] >= RANK[old.get('state', 'ok')]
    for k, v in fact.items():
        if k in ('state', 'reason'): continue
        old[k] = v
    if 'state' in fact and worse:
        if fact['state'] != old.get('state') or fact.get('reason'): old.pop('reason', None)
        put(old, state=fact['state'], reason=fact.get('reason'))


class Who:
    """시스템마다 다른 이름(FQDN, IP, 파드 이름)을 표의 서버/VM으로 바꾼다"""
    def __init__(self, servers, vms):
        self.pods, self.unknown, self.exact, self.globs = {}, {}, {}, []
        for kind, col, rows in (('node', '서버', servers), ('vm', 'VM', vms)):
            for r in rows:
                if '*' in r[col]: self.globs.append(r[col]); continue
                for n in [r[col], *r.many('별칭')]:
                    if self.exact.setdefault(n, (kind, r[col])) != (kind, r[col]): errors.append(f'{r.where}: 이름/별칭 "{n}"을 {self.exact[n][1]}도 쓰고 있습니다')

    def find(self, name, pod=True):
        short = name if re.match(r'^[\d.]+$', name) else name.split('.')[0]
        for n in (name, short):
            if n in self.exact: return self.exact[n]
        if pod and short in self.pods: return self.find(self.pods[short], False)
        if any(fnmatch.fnmatchcase(short, g) for g in self.globs): return 'vm', short
        return None, None


def collect(raw, who, sample, vm_conf):
    f, now = Facts(), datetime.now(timezone.utc); f.minio_nodes = set()
    files = sorted(raw.glob('*.json')) if raw else []
    if raw and not raw.is_dir(): errors.append(f'수집 폴더 {raw}가 없습니다')
    # 파드 위치와 VM의 IP를 먼저 알아야 MinIO 주소와 Prometheus instance를 서버와 VM으로 바꿀 수 있다
    files.sort(key=lambda p: not p.name.startswith(('k8s', 'vm-site')))
    hand = raw / 'vm-site.csv' if raw else None
    if hand and hand.exists() and not (raw / 'vm-site.json').exists():
        try:
            read_vm_site(f, list(csv.DictReader(io.StringIO(decode(hand), newline=''))), who, vm_conf, False)
            days = int((now.timestamp() - hand.stat().st_mtime) / 86400)
            if days >= 7: problems.append(f'VM 목록(vm-site.csv)을 받은 지 {days}일이 지났습니다')
        except (ValueError, KeyError, TypeError, AttributeError) as e: problems.append(f'수집 파일 vm-site.csv를 읽지 못했습니다: {e}')
    for p in files:
        n, at = p.name[:-5], datetime.fromtimestamp(p.stat().st_mtime, timezone.utc)
        try:
            docs = documents(p.read_text('utf-8-sig'))
            if not docs: raise ValueError('빈 파일')
            if n.endswith('.facts'):
                t = read_facts(f, docs, who)
                if t: at = datetime.fromisoformat(t.replace('Z', '+00:00')).astimezone(timezone.utc)
            elif n.startswith('k8s'): read_k8s(f, docs, who)
            elif n == 'vm-site': read_vm_site(f, docs[0], who, vm_conf, True)
            elif n.startswith('minio'): read_minio(f, docs, who)
            elif n.startswith('smart-'): read_smart(f, docs, who, n[6:])
            elif n in ('prom-vm-cpu', 'prom-vm-mem', 'prom-bucket'): read_prom(f, docs, who, n[5:])
            else: problems.append(f'수집 파일 {p.name}: 모르는 이름이라 읽지 않았습니다'); continue
            f.times[p.name] = at
            age = (now - at).total_seconds() / 60
            if age > STALE_MIN and not sample: problems.append(f'{p.name} 수집이 {round(age)}분 전에 멈췄습니다')
        except (ValueError, KeyError, TypeError, AttributeError, IndexError) as e:
            problems.append(f'수집 파일 {p.name}을 읽지 못했습니다: {e!r}' if not isinstance(e, ValueError) else f'수집 파일 {p.name}을 읽지 못했습니다: {e}')
    return f


# ---------------- 디스크 슬롯 ----------------
def place_drives(f, rows):
    """시리얼 → 경로 순으로 drives.csv에서 슬롯을 찾고, 없으면 경로 번호로 추정한다"""
    by, out, lost = {}, {}, {}
    for r in rows:
        for k in ('시리얼', '경로'):
            if r[k] and r['슬롯'].isdigit(): by[r['서버'], r[k]] = int(r['슬롯'])
    zero = {s for s, d, _ in f.drives if re.search(r'(?<!\d)0+$', d.get('path', ''))}
    for server, d, set_index in f.drives:
        d = dict(d); slot, sure = d.pop('slot', None), True
        dev = d.pop('device', '')
        if slot is None: slot = by.get((server, d.get('serial'))) or by.get((server, d.get('path')))
        if slot is None:
            m = re.search(r'(\d+)$', d.get('path', '')); sure = False
            if m: slot = int(m[1]) + (server in zero)
        if not slot:
            lost.setdefault(server, []).append(d.get('serial') or d.get('path') or dev); continue
        if set_index is not None: d['setIndex'] = set_index
        if not sure: d['slotGuess'] = True
        merge(out, f'{server}/{slot}', d)
    for s, names in lost.items(): problems.append(f'{s}: 슬롯을 모르는 디스크 {len(names)}개 (drives.csv에 시리얼 등록): {", ".join(names[:3])}')
    return out


# ---------------- 합치기 ----------------
def build(folder, raw):
    t = {n: table(folder, n) for n in TABLES}
    if any('.csv 파일이 없습니다' in e or '제목 줄에' in e for e in errors): return None, None
    conf = {r['항목']: r for r in t['settings']}
    get = lambda k, d='': conf[k]['값'] if k in conf and conf[k]['값'] else d
    sample = '샘플' in conf and Row({'v': get('샘플')}).yes('v')
    parts, racks = [r['파트'] for r in t['parts']], {r['랙']: r.num('높이U', lo=1) or 42 for r in t['racks']}
    pools, services = [r['풀'] for r in t['pools']], [r['서비스'] for r in t['services']]
    servers = {r['서버'] for r in t['servers']}
    for r in t['drives']: ref(r, '서버', servers, '서버'); r.num('슬롯', need=True, lo=1)
    for r in t['parts']:
        if not re.match(r'^#[0-9a-fA-F]{6}$', r['색']): errors.append(f'{r.where}: 색은 #1f8f80 형식으로 적어 주세요')
    who = Who(t['servers'], t['vms'])
    vm_conf = {r['항목']: r['값'] for r in t['vm-site']}
    for r in t['vm-site']:
        if r['항목'] not in VM_SITE: errors.append(f'{r.where}: 모르는 항목 "{r["항목"]}"')
        elif r['항목'].endswith('단위') and r['값'].upper() not in ('TB', 'GB', 'MB', 'KB', 'B'): errors.append(f'{r.where}: 단위는 TB, GB, MB, KB, B 중 하나입니다')
    f = collect(raw, who, sample, vm_conf)
    drives = place_drives(f, t['drives'])

    inv = {'title': get('제목', '인프라 구성 현황'), 'sample': sample, 'vmTargetPct': conf['VM권장사용률'].num('값') if 'VM권장사용률' in conf else 50,
           'racks': [{'id': r['랙'], 'name': r['이름'] or r['랙'], 'units': racks[r['랙']]} for r in t['racks']],
           'parts': [{'id': r['파트'], 'name': r['이름'] or r['파트'], 'color': r['색']} for r in t['parts']], 'nodes': []}

    used, unknown_disks = {}, []
    for r in t['servers']:
        sid, fact = r['서버'], f.nodes.get(r['서버'], {})
        if not r['랙']: errors.append(f'{r.where}: "랙" 칸이 비어 있습니다')
        rack, u, h = ref(r, '랙', racks, '랙'), r.num('U', need=True, lo=1), r.num('높이U', lo=1) or 1
        role = r['역할'] or '작업'
        if role not in ROLES: errors.append(f'{r.where}: 역할은 {", ".join(ROLES)} 중 하나입니다')
        if u and rack in racks:
            if u + h - 1 > racks[rack]: errors.append(f'{r.where}: U{u}부터 {h}U는 {rack}({racks[rack]}U)을 벗어납니다')
            for x in range(u, u + h):
                if (rack, x) in used: errors.append(f'{r.where}: {rack} U{x}에 이미 {used[rack, x]}이(가) 있습니다'); break
                used[rack, x] = sid
        n = put({'id': sid, 'rack': rack, 'u': u, 'h': h, 'role': ROLES.get(role), 'owner': ref(r, '파트', parts, '파트')}, purpose=r['용도'],
                cpu=r.num('CPU') or fact.get('cpu'), memGB=r.num('메모리GB') or fact.get('memGB'), workloads=r.many('워크로드') or fact.get('workloads'))
        mine = {int(k.rpartition('/')[2]): d for k, d in drives.items() if k.rpartition('/')[0] == sid}
        count = r.num('디스크수')
        if count is None: count = max(mine, default=0)
        over = sorted(s for s in mine if s > count)
        if over:
            problems.append(f'{sid}: 디스크수는 {count}인데 슬롯 {", ".join(map(str, over))}번이 수집되었습니다')
            for s in over: drives.pop(f'{sid}/{s}')
        size = r.num('디스크TB', whole=False)
        if count:
            some = next((d for d in mine.values() if d.get('sizeTB')), {})
            n['drives'] = put({'count': count}, model=r['디스크모델'] or next((d['model'] for d in mine.values() if d.get('model')), 'NVMe'), sizeTB=size or some.get('sizeTB'))
            if sid not in {k for k, *_ in f.drives} and 'drives' not in f.complete: unknown_disks.append(sid)
            elif 'drives' not in f.complete and len(mine) < count: problems.append(f'{sid}: 디스크 {count}개 중 {count - len(mine)}개는 상태가 수집되지 않았습니다')
        if r['MinIO풀']: ref(r, 'MinIO풀', pools, 'MinIO 풀')
        if f.k8s and role != '스위치' and sid not in f.k8s: merge(f.nodes, sid, {'state': 'warn', 'reason': 'k8s 노드 목록에 없음'})
        inv['nodes'].append(n)

    minio = {'part': get('MinIO파트'), 'pools': [], 'buckets': []}
    if minio['part'] and minio['part'] not in parts: errors.append(f'{conf["MinIO파트"].where}: 파트 "{minio["part"]}"이(가) 없습니다')
    for i, r in enumerate(t['pools']):
        fact = f.pools.get(i, {}); size, parity = r.num('세트크기', lo=1), r.num('패리티')
        size = fact.get('setSize') if size is None else size; parity = fact.get('parity') if parity is None else parity
        members = [s['서버'] for s in t['servers'] if s['MinIO풀'] == r['풀']]
        if size is None or parity is None: errors.append(f'{r.where}: 세트크기와 패리티를 적거나 MinIO 정보를 수집해 주세요')
        elif parity > size / 2: errors.append(f'{r.where}: 패리티 {parity}은(는) 세트크기 {size}의 절반을 넘을 수 없습니다')
        minio['pools'].append({'name': r['풀'], 'nodes': members, 'setSize': size, 'parity': parity})
    for r in t['buckets']:
        if not r['파트']: errors.append(f'{r.where}: "파트" 칸이 비어 있습니다')
        minio['buckets'].append(put({'name': r['버킷'], 'part': ref(r, '파트', parts, '파트')}, purpose=r['용도'], quotaTB=r.num('쿼터TB', whole=False)))
    extra = set(f.buckets) - {r['버킷'] for r in t['buckets']}
    if extra: who.unknown['담당 파트가 없는 버킷 (buckets.csv)'] = extra
    inv['minio'] = minio

    # VM: 이름에 *가 있으면 한 줄이 여러 대. 개수를 비우면 수집된 만큼, 적으면 그 수만큼 보인다
    inv['vms'], taken = [], {r['VM'] for r in t['vms'] if '*' not in r['VM']}
    for r in t['vms']:
        pat, count = r['VM'], r.num('개수')
        if not r['서비스']: errors.append(f'{r.where}: "서비스" 칸이 비어 있습니다')
        svc, spec = ref(r, '서비스', services, '서비스'), {'vcpu': r.num('vCPU'), 'memGB': r.num('메모리GB'), 'diskGB': r.num('디스크GB')}
        if '*' in pat:
            if pat.count('*') > 1: errors.append(f'{r.where}: *는 한 번만 쓸 수 있습니다'); continue
            names = sorted((v for v in f.vms if v not in taken and fnmatch.fnmatchcase(v, pat)), key=lambda v: [int(x) if x.isdigit() else x for x in re.split(r'(\d+)', v)])
            seen = bool(names)
            if count is None and not seen:
                if 'vms' in f.complete: problems.append(f'{pat}: 해당하는 VM이 하나도 수집되지 않았습니다')
                else: errors.append(f'{r.where}: VM 목록이 수집되지 않았으니 "개수"를 적어 주세요')
            if count is not None and len(names) > count: problems.append(f'{pat}: 개수는 {count}인데 {len(names)}대가 있습니다')
            i = 0
            while count is not None and len(names) < min(count, 500):
                i += 1; v = pat.replace('*', str(i))
                if v in names or v in taken: continue
                names.append(v)
                if seen or 'vms' in f.complete: merge(f.vms, v, {'state': 'warn', 'reason': '수집된 VM 목록에 없음'})
        else:
            names = [pat]
            if count not in (None, 1): errors.append(f'{r.where}: 여러 대면 이름에 *를 넣어 주세요 (예: {pat}-*)')
            if 'vms' in f.complete and pat not in f.vms: merge(f.vms, pat, {'state': 'warn', 'reason': '수집된 VM 목록에 없음'})
        taken |= set(names)
        for v in names:
            fact = f.vms.get(v, {})
            inv['vms'].append(put({'id': v, 'service': svc}, role=r['역할'], avatar=r.yes('로봇'), **{k: x if x is not None else fact.get(k) for k, x in spec.items()}))
    vm_ids = {v['id']: v['service'] for v in inv['vms']}

    inv['services'] = []
    for r in t['services']:
        links = []
        if not r['파트']: errors.append(f'{r.where}: "파트" 칸이 비어 있습니다')
        for l in r.many('연결'):
            m = re.match(r'^([^>:]+)>([^>:]+)(?::(.*))?$', l)
            if not m: errors.append(f'{r.where}: 연결 "{l}"은 "보내는VM>받는VM:설명" 형식으로 적어 주세요'); continue
            a, b = m[1].strip(), m[2].strip()
            for v in (a, b):
                if vm_ids.get(v) != r['서비스']: errors.append(f'{r.where}: 연결의 VM "{v}"이(가) 이 서비스에 없습니다')
            links.append({'from': a, 'to': b, 'label': (m[3] or '').strip()})
        inv['services'].append(put({'id': r['서비스'], 'name': r['이름'] or r['서비스'], 'part': ref(r, '파트', parts, '파트')}, icon=r['로고'], purpose=r['용도'], cluster='k8s' if r.yes('k8s') else None, links=links))

    for what, names in who.unknown.items(): problems.append(f'{what}: {", ".join(sorted(names)[:5])}{f" 외 {len(names) - 5}개" if len(names) > 5 else ""}')
    if 'prom-vm-cpu.json' in f.times:
        blind = [v for v in vm_ids if f.vms.get(v, {}).get('state') != 'off' and ('cpuPct' not in f.vms.get(v, {}) or 'memPct' not in f.vms.get(v, {}))]
        if blind: problems.append(f'Prometheus에 사용률이 없는 VM {len(blind)}대: {", ".join(blind[:5])}{" 등" if len(blind) > 5 else ""}')
    if not f.times: problems.append('수집된 상태가 없습니다. 정상 표시는 실제로 확인한 결과가 아닙니다')
    elif unknown_disks: problems.append(f'디스크 상태를 수집하지 않는 서버: {", ".join(unknown_disks[:6])}{" 등" if len(unknown_disks) > 6 else ""}')
    keep = lambda group, keys: {k: v for k, v in group.items() if v and k in keys}
    drop = lambda d, *ks: {k: v for k, v in d.items() if k not in ks}
    st = {'updatedAt': min(f.times.values()).isoformat(timespec='seconds') if f.times else None, 'problems': problems,
          'nodes': {k: drop(v, 'cpu', 'memGB', 'workloads') for k, v in f.nodes.items()},
          'drives': drives, 'vms': {k: drop(v, 'vcpu', 'memGB', 'diskGB') for k, v in keep(f.vms, vm_ids).items()},
          'buckets': keep(f.buckets, {b['name'] for b in minio['buckets']})}
    return inv, st


def write(path, data):
    """화면이 반만 쓰인 파일을 읽지 않도록 임시 파일에 쓰고 바꿔치기한다"""
    text = json.dumps(data, ensure_ascii=False, indent=1) + '\n'
    if path.exists() and path.read_text('utf-8') == text: return False
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix='.' + path.name)
    with os.fdopen(fd, 'w', encoding='utf-8') as o: o.write(text)
    os.chmod(tmp, 0o644); os.replace(tmp, path)
    return True


def main():
    a = argparse.ArgumentParser(description='표와 수집 파일을 합쳐 inventory.json, status.json을 만든다')
    a.add_argument('--data', type=Path, default=HERE / 'data', help='표(CSV) 폴더')
    a.add_argument('--raw', type=Path, help='수집 파일 폴더. 생략하면 표만으로 만든다')
    a.add_argument('--out', type=Path, default=HERE.parent, help='결과를 쓸 폴더')
    a.add_argument('--check', action='store_true', help='검사만 하고 쓰지 않는다')
    o = a.parse_args()
    inv, st = build(o.data.expanduser(), o.raw.expanduser() if o.raw else None)
    if errors:
        print(f'오류 {len(errors)}건. 아무것도 쓰지 않았습니다.', *errors, *problems, sep='\n  ', file=sys.stderr); return 1
    print(f'서버 {len(inv["nodes"])}, 디스크 {sum(n.get("drives", {}).get("count", 0) for n in inv["nodes"])}, 서비스 {len(inv["services"])}, VM {len(inv["vms"])}, 버킷 {len(inv["minio"]["buckets"])}')
    if problems: print(f'확인할 항목 {len(problems)}건 (화면에도 나옵니다)', *problems, sep='\n  ')
    if o.check: print('검사만 했습니다.'); return 0
    for name, data in (('inventory.json', inv), ('status.json', st)):
        print(f'{name}: {"바뀜" if write(o.out.expanduser() / name, data) else "그대로"}')
    return 0


if __name__ == '__main__': sys.exit(main())

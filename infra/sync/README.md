# 구성 데이터 입력과 연결

```
사람이 고치는 표   data/*.csv  ─┐
                               ├─ sync.py ─→ inventory.json, status.json ─→ 화면 (30초마다 다시 읽음)
시스템에서 수집    raw/*.json  ─┘
```

이름, 위치, 담당 파트처럼 시스템이 모르는 것은 표에 적고, 상태와 사용률은 수집합니다. 합치는 규칙은 하나입니다.

> **표에 적은 값이 우선입니다. 칸을 비우면 수집한 값을 씁니다.**

표에 오류가 있으면 줄 번호와 이유를 알려 주고 아무것도 쓰지 않으므로, 화면에는 마지막으로 성공한 내용이 남습니다. 파일 형식은 맞지만 수집 내용과 다른 점(등록 안 된 서버, 개수 차이)은 화면의 "확인할 항목"에 나옵니다.

## 무엇을 바꾸려면

| 바꿀 것 | 고칠 곳 |
|---|---|
| 서버 위치 | `servers.csv`의 `랙`, `U` (차지하는 가장 아래 칸) |
| 서버 추가, 제거 | `servers.csv`에 줄을 추가하거나 삭제 |
| 랙 추가, 이름 | `racks.csv` |
| 디스크 개수 | `servers.csv`의 `디스크수`. 비우면 MinIO에서 수집된 수 |
| VM 개수 | `vms.csv`의 `개수` (아래 참고) |
| 화면에 보이는 이름 | `parts.csv`, `racks.csv`, `services.csv`의 `이름` |
| 담당 파트 | `servers.csv`, `services.csv`, `buckets.csv`의 `파트` |
| VM 사이의 연결선 | `services.csv`의 `연결`: `github-1>github-2:복제`. 여러 개는 `;`로 구분 |
| 화면 제목, 권장 사용률, 샘플 표시 | `settings.csv` |

첫 칸(`파트`, `랙`, `서버`, `서비스`, `VM`, `버킷`, `풀`)은 다른 표가 가리키는 고유 이름입니다. 바꾸면 그 이름을 쓰는 다른 표도 함께 고쳐야 합니다. 첫 칸이 `#`으로 시작하는 줄은 무시합니다. 엑셀로 저장한 CSV(UTF-8, 한글 Windows 기본 형식)를 모두 읽습니다.

### VM 개수

이름에 `*`를 넣으면 한 줄이 여러 대를 뜻합니다.

| VM | 개수 | 결과 |
|---|---|---|
| `github-1` | | 한 대 |
| `ci-worker-*` | `5` | 항상 5대. 수집된 VM이 모자라면 부족한 만큼 "주의", 넘치면 확인할 항목에 표시 |
| `ci-worker-*` | (비움) | 수집된 이름 중 맞는 것을 모두 표시. VM이 늘고 줄면 화면도 따라감 |

### 이름이 시스템마다 다를 때

`별칭`에 다른 이름을 `;`로 구분해 적습니다. 예: `k8s-node-05;10.0.0.15`. k8s 노드 이름, MinIO 주소, Prometheus의 `instance`를 이 값으로 찾습니다. 포트와 도메인 뒷부분은 떼고 비교합니다. MinIO가 파드라면 파드가 떠 있는 서버를 k8s에서 찾으므로 별칭이 필요 없습니다.

### 디스크 슬롯

`drives.csv`에 `서버, 슬롯, 시리얼, 경로`(예: `bm-05,7,S6XXNE0T,/data7`)를 적어 두면 고장 난 디스크의 위치를 정확히 짚습니다. 없으면 MinIO 경로 끝 번호를 슬롯으로 **추정**하고, 화면에도 추정이라고 표시합니다. 경로 번호와 실제 슬롯은 다를 수 있으니 디스크를 뽑기 전에 시리얼을 확인하세요. `smartctl` 결과는 경로가 없어서 시리얼을 적어야 연결됩니다.

## 실제 연결

관리용 서버 한 대에서 `collect.sh`를 1분마다 돌립니다. 모두 조회 명령입니다.

| 원본 파일 | 명령 | 얻는 것 | 필요한 권한 |
|---|---|---|---|
| `k8s.json` | `kubectl get nodes,pods -A -o json` | 노드 상태, CPU, 메모리, 떠 있는 파드 | nodes, pods 조회 |
| `k8s-ci.json` | 자체 CI에서 `kubectl get nodes -o json` | CI VM의 목록과 상태 | nodes 조회 |
| `vm-site.json` | VM 사이트의 목록 API | VM 목록, 켜짐/꺼짐, 크기, IP | 목록 조회 토큰 |
| `minio.json` | `mc admin info --json` | 디스크 상태, 복구 중 여부, 세트 번호, 세트 크기, 패리티 | `admin:ServerInfo` |
| `smart-<서버>.json` | `smartctl -a -j` | NVMe 수명, 온도, 매체 오류 | ssh, `sudo smartctl` |
| `prom-vm-cpu.json`, `prom-vm-mem.json` | Prometheus `/api/v1/query` | VM 사용률(%) | 조회 |
| `prom-bucket.json` | Prometheus `/api/v1/query` | 버킷 사용량 | 조회 |
| `*.facts.json` | 직접 만든 수집기 | 무엇이든 (아래 형식) | |

1. `collect.sh` 위쪽의 빈 값을 채우거나 `~/.infra-collect.env`에 적습니다. 준비된 것부터 하나씩 켜도 됩니다.
2. `settings.csv`의 `샘플`을 비웁니다.
3. `python3 infra/sync/sync.py --raw ~/.infra-raw --check`로 결과를 먼저 봅니다.
4. cron에 등록합니다: `* * * * * /경로/infra/sync/collect.sh >> $HOME/infra-sync.log 2>&1`

수집에 실패하면 이전 값을 유지하고, 10분이 지나면 어느 수집이 멈췄는지 화면에 나옵니다.

**원본 파일에는 파드 설정 등 내부 정보가 들어 있으니 웹에서 보이는 폴더에 두지 마세요.** 기본값은 `~/.infra-raw`입니다.

### VM 사이트

사이트가 아래 형식으로 목록을 주면 바로 연결됩니다. `name`만 필수입니다.

```json
{
  "total": 2,
  "vms": [
    { "name": "github-1", "state": "running", "ip": "10.0.1.11", "vcpu": 16, "memGB": 128, "diskGB": 2000 },
    { "name": "ci-worker-4", "state": "stopped", "ip": "10.0.1.24", "vcpu": 16, "memGB": 64, "diskGB": 500 }
  ]
}
```

형식이 다르면 사이트를 고치지 않고 `data/vm-site.csv`의 `값`만 바꿉니다. 예를 들어 사이트가 `{"data": {"items": [{"hostname": "github-1", "status": "ACTIVE", "memoryMb": 131072}]}}`를 준다면 `목록 위치`는 `data.items`, `이름`은 `hostname`, `상태`는 `status`, `메모리`는 `memoryMb`, `메모리 단위`는 `MB`, `정상 상태값`은 `ACTIVE`입니다.

1. `collect.sh`의 `VM_SITE_URL`에 목록 API 주소를 적습니다.
2. 로그인이 필요하면 `~/.infra-vm-site.header`에 `Authorization: Bearer 토큰`처럼 한 줄로 적고 `chmod 600`을 합니다. 저장소에는 올리지 마세요.
3. 목록이 여러 쪽으로 나뉘면 주소에서 한 번에 받는 개수를 늘립니다. `전체 개수`를 맞춰 두면 잘렸을 때 화면에 알려 줍니다.

**API가 없으면** 사이트에서 받은 목록을 CSV로 저장해 `~/.infra-raw/vm-site.csv`로 넣습니다. 이때 `값`에는 CSV의 제목을 적습니다. VM 목록과 크기만 쓰고, 받은 뒤에 바뀌었을 수 있는 켜짐/꺼짐은 쓰지 않습니다.

어느 서비스의 VM인지는 `vms.csv`의 이름 규칙으로 정합니다. 규칙에 맞지 않는 VM은 확인할 항목에 나옵니다. 크기를 사이트 값으로 보려면 `vms.csv`의 `vCPU`, `메모리GB`, `디스크GB`를 비웁니다.

### Prometheus

`collect.sh`의 `PROM`에 주소를 적습니다. 기본 질의는 VM에 `node_exporter`가 있다고 보고, 최근 5분의 CPU와 현재 메모리를 가져옵니다. 다른 exporter를 쓰면 `CPU_QUERY`와 `MEM_QUERY`를 바꾸되, 결과가 VM마다 한 줄, 값은 0~100이어야 합니다.

`instance`가 `10.0.1.11:9100`처럼 IP여도 VM 사이트가 IP를 알려 주면 자동으로 연결됩니다. 사용률이 없는 VM은 확인할 항목에 나옵니다. 버킷 사용량은 Prometheus가 MinIO 지표를 수집하고 있어야 나옵니다.

### 화면 파일을 어디에 둘까

- **관리용 서버의 웹 서버(권장)**: 저장소를 받아 그대로 띄우고 게시판에 iframe으로 넣습니다. 게시판이 https면 이 주소도 https여야 합니다.
- **사내 GitHub Pages**: 화면은 Pages에 두고, 데이터만 웹 서버에서 읽습니다: `infra.html?inventory=https://주소/inventory.json&status=https://주소/status.json`. 데이터 쪽에 CORS 설정이 필요합니다. 1분마다 상태를 커밋하는 방식은 기록이 계속 쌓여 맞지 않습니다.

### 직접 만든 수집기: `infra-facts/1`

위 표에 없는 시스템은 이 형식으로 `RAW` 폴더에 `이름.facts.json`을 쓰면 됩니다. 모든 항목은 선택입니다.

```json
{
  "schema": "infra-facts/1",
  "collectedAt": "2026-12-22T09:00:00+09:00",
  "complete": ["vms"],
  "nodes": { "bm-09": { "state": "warn", "reason": "전원 한쪽 꺼짐" } },
  "drives": { "bm-05/7": { "state": "failed", "reason": "읽기 오류", "wearPct": 61, "tempC": 58 } },
  "vms": { "github-1": { "state": "ok", "vcpu": 16, "memGB": 128, "diskGB": 2000, "cpuPct": 38, "memPct": 72 } },
  "buckets": { "warehouse": { "usedTB": 64 } }
}
```

- `state`: `ok`, `warn`, `failed`, `healing`, `off`. 여러 곳에서 같은 대상을 다르게 말하면 더 나쁜 상태를 보여줍니다.
- `complete`: 전체 목록을 담았다는 뜻(`vms`, `drives`). `vms`를 적으면 목록에 없는 VM을 "주의"로 표시하고, `drives`를 적으면 빠진 디스크를 정상으로 봅니다. 일부만 담았다면 적지 마세요.
- `collectedAt`을 빼면 파일 수정 시각을 씁니다.

## 샘플로 돌려 보기

`python3 infra/sync/sync.py --raw infra/sync/sample-raw`

`inventory.json`과 `status.json`은 이 명령이 만드는 결과물입니다. 직접 고치면 다음 실행 때 덮어씁니다.

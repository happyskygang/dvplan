# 인프라 구성 현황 (3D)

베어메탈 랙과 NVMe, 그 위에서 도는 MinIO, VM 위의 서비스(GitHub, Bitbucket, SVN, 자체 CI 등)를 한 화면에 보여줍니다. 빌드가 필요 없고 외부 접속도 하지 않습니다. 들어 있는 값은 모두 샘플입니다.

## 실행

저장소 루트에서 `python3 -m http.server 8765`를 실행하고 `http://localhost:8765/infra.html`을 엽니다. 파일을 더블클릭해서 열면 브라우저가 데이터 읽기를 막습니다.

필요한 파일은 `infra.html`, `infra/`, `vendor/three/`입니다.

## 우리 환경에 맞추기

**이름, 위치, 개수를 바꾸거나 실제 시스템에 연결하는 방법은 [sync/README.md](sync/README.md)에 있습니다.** 표(CSV)를 고치고 `sync.py`를 실행하면 아래의 `inventory.json`과 `status.json`이 만들어집니다. 다른 도구로 두 파일을 직접 만들어도 됩니다.

| 파일 | 내용 |
|---|---|
| `sync/` | 표, 수집 스크립트, 둘을 합치는 도구 |
| `inventory.json` | 구성: 랙, 서버, 파트, MinIO, 버킷, 서비스, VM. `sync.py`의 결과물입니다. |
| `status.json` | 상태: 디스크, 서버, VM, 버킷 사용량. 화면이 30초마다 다시 읽습니다. |
| `app.js` 맨 위 | 데이터 주소, 갱신 주기, 색 |
| `model.js` | 두 파일을 합치고 MinIO 안전 여유를 계산 |
| `panel.js` | 오른쪽 설명 문구 |
| `hardware.js` | 서버, 스위치, 드라이브 트레이, 레일, 문의 무늬 |

실제 데이터를 넣으면 `sync/data/settings.csv`의 `샘플`을 비웁니다(`inventory.json`에서는 `"sample": false`). 그러면 "샘플 데이터" 표시가 사라지고, 상태가 10분 넘게 갱신되지 않으면 경고가 나옵니다.

**서버, IP, 파트 이름 같은 실제 데이터는 공개 저장소에 올리지 마세요.** 주소를 따로 지정할 수도 있습니다: `infra.html?inventory=/data/inventory.json&status=/data/status.json`. 다른 서버의 주소라면 그 서버에 CORS 설정이 필요합니다.

### inventory.json

- `nodes[].u`: 서버가 차지하는 가장 아래 U 번호. `h`는 높이(U)입니다.
- `nodes[].owner`: 서버를 담당하는 파트의 `id`. 서버 이름표 옆 띠의 색이 됩니다.
- `nodes[].role`: `worker`, `control-plane`, `switch`. `switch`는 네트워크 스위치 모양으로 그립니다.
- `nodes[].drives`: NVMe 개수, 모델, 용량. 슬롯은 1번부터 왼쪽에서 오른쪽입니다.
- `minio.pools[]`: `setSize`는 이레이저 세트 크기, `parity`는 패리티 수(EC:4면 4)입니다.
- `vms[].avatar`: `true`면 케이스 안에 막대 대신 일꾼 로봇이 나옵니다. CPU나 메모리 중 하나라도 권장 사용률 이상이면 일하는 얼굴, 둘 다 미만이면 졸린 얼굴, 꺼지면 잠든 얼굴입니다.
- `vmTargetPct`: VM 권장 사용률(%). 게이지의 눈금 위치이고, 이 값보다 낮으면 주황색이 됩니다.
- `services[]`: VM 위에서 도는 서비스. 선반 한 칸이 됩니다. VM을 k8s로 묶었으면 `"cluster": "k8s"`를 적습니다(예: 자체 CI). 테두리와 공용 네트워크 선으로 묶어 표시합니다.
- `services[].icon`: 로고 이름. `infra/icons/<이름>.svg`를 라벨과 VM 케이스에 표시합니다. 다른 로고는 SVG 파일을 넣고 이름을 적으면 됩니다.
- `services[].links`: VM 사이의 연결. `{"from": "github-1", "to": "github-2", "label": "복제"}`처럼 적으면 화살표로 잇습니다. 한쪽 VM이 꺼지거나 고장이면 회색으로 바뀝니다. 실제 복제 상태를 확인한 결과는 아닙니다.
- `vms[].service`: VM이 속한 서비스의 `id`. 담당 파트는 서비스의 `part`를 따릅니다. `role`은 VM 받침에 적히는 짧은 이름입니다. 케이스 높이는 `vcpu`, 받침의 게이지와 케이스 안의 막대는 `status.json`의 `cpuPct`와 `memPct`입니다.

랙, 서버, 파트, 서비스가 서로 맞지 않으면 화면 오른쪽 위에 무엇이 틀렸는지 나옵니다.

### status.json

정상인 디스크는 적지 않아도 됩니다. **빠진 항목은 정상으로 표시되므로**, 수집에 실패한 서버는 `nodes`에 `"state": "warn"`과 이유를 넣어 주세요.

```json
{
  "updatedAt": "2026-12-22T09:00:00+09:00",
  "nodes": { "bm-09": { "state": "warn", "reason": "상태 수집 실패" } },
  "drives": { "bm-05/7": { "state": "failed", "reason": "읽기 오류 반복", "wearPct": 61, "tempC": 58 } },
  "vms": { "github-1": { "state": "ok", "cpuPct": 41, "memPct": 80 } },
  "buckets": { "warehouse": { "usedTB": 64 } }
}
```

`state`는 `ok`, `warn`, `failed`, `healing`, `off` 중 하나입니다. 디스크 키는 `서버/슬롯`입니다.

값을 가져올 만한 곳:

- 디스크 온라인 여부, 복구 상태, 세트 번호: `mc admin info --json <alias>`
- NVMe 수명, 온도, 오류: 각 서버의 `nvme smart-log -o json /dev/nvmeXn1` 또는 `smartctl -a -j`
- 버킷 사용량: `mc du --json` 또는 MinIO Prometheus 지표
- VM 사용률: VM 플랫폼 API 또는 Prometheus

`sync/collect.sh`와 `sync/sync.py`가 이 값들을 모아 `status.json`으로 바꿉니다. `problems`에 적힌 문장은 화면의 "확인할 항목"에 나옵니다.

## 알아둘 점

- 랙 크기는 폭 600mm, 깊이 1070mm, 1U 44.45mm 비율입니다. 서버 앞면은 특정 제조사 모델이 아니라 일반적인 모양입니다.
- **MinIO 세트 배치는 추정값입니다.** 슬롯 순으로 서버를 돌며 채운다고 가정합니다. `mc admin info`의 세트 번호와 다르면 `status.json`의 디스크 항목에 `"setIndex": 0`처럼(0부터) 적어 주세요. 이 값이 틀리면 "몇 개 더 고장 나도 동작"도 틀립니다.
- 안전 여유는 쓰기 기준입니다. 고장, 복구 중, 꺼진 디스크를 모두 잃은 것으로 셉니다.
- 저장 가능 용량은 디스크 용량에서 패리티만 뺀 값이라 실제보다 조금 크게 나옵니다.
- 선을 따라 흐르는 빛은 연결 관계를 보여주는 표시이며 실제 통신량이 아닙니다. 랙의 케이블은 서버마다 같은 랙의 스위치에 연결된다고 보고 그립니다.
- 버킷은 여러 디스크에 나뉘어 저장되므로 특정 디스크를 특정 파트에 연결하지 않습니다.
- `icons/`의 로고는 [Simple Icons](https://simpleicons.org) 13.21.0(CC0)에서 받았습니다. 로고의 상표권은 각 회사와 프로젝트에 있으므로 서비스를 구분하는 용도로만 씁니다.

# 인프라 구성 현황 (3D)

베어메탈 랙과 NVMe, MinIO 용량, 파트별 VM을 한 화면에 보여줍니다. 빌드가 필요 없고 외부 접속도 하지 않습니다. 들어 있는 값은 모두 샘플입니다.

## 실행

저장소 루트에서 `python3 -m http.server 8765`를 실행하고 `http://localhost:8765/infra.html`을 엽니다. 파일을 더블클릭해서 열면 브라우저가 데이터 읽기를 막습니다.

필요한 파일은 `infra.html`, `infra/`, `vendor/three/`입니다.

## 우리 환경에 맞추기

| 파일 | 내용 |
|---|---|
| `inventory.json` | 구성: 랙, 서버, 파트, MinIO, 버킷, VM. 바뀔 때만 고칩니다. |
| `status.json` | 상태: 디스크, 서버, VM, 버킷 사용량. 화면이 30초마다 다시 읽습니다. |
| `app.js` 맨 위 | 데이터 주소, 갱신 주기, 색 |
| `model.js` | 두 파일을 합치고 MinIO 안전 여유를 계산 |
| `panel.js` | 오른쪽 설명 문구 |

실제 데이터를 넣으면 `inventory.json`의 `sample`을 `false`로 바꿉니다. 그러면 "샘플 데이터" 표시가 사라지고, 상태가 10분 넘게 갱신되지 않으면 경고가 나옵니다.

**서버, IP, 파트 이름 같은 실제 데이터는 공개 저장소에 올리지 마세요.** 주소를 따로 지정할 수도 있습니다: `infra.html?inventory=/data/inventory.json&status=/data/status.json`. 다른 서버의 주소라면 그 서버에 CORS 설정이 필요합니다.

### inventory.json

- `nodes[].u`: 서버가 차지하는 가장 아래 U 번호. `h`는 높이(U)입니다.
- `nodes[].owner`: 서버를 담당하는 파트의 `id`. 서버 왼쪽 띠의 색이 됩니다.
- `nodes[].drives`: NVMe 개수, 모델, 용량. 슬롯은 1번부터 왼쪽에서 오른쪽입니다.
- `minio.pools[]`: `setSize`는 이레이저 세트 크기, `parity`는 패리티 수(EC:4면 4)입니다.
- `vms[].purpose`: 용도. 같은 용도끼리 묶어서 보여줍니다. `host`는 알 때만 적습니다.

랙, 서버, 파트가 서로 맞지 않으면 화면 오른쪽 위에 무엇이 틀렸는지 나옵니다.

### status.json

정상인 디스크는 적지 않아도 됩니다. **빠진 항목은 정상으로 표시되므로**, 수집에 실패한 서버는 `nodes`에 `"state": "warn"`과 이유를 넣어 주세요.

```json
{
  "updatedAt": "2026-12-22T09:00:00+09:00",
  "nodes": { "bm-09": { "state": "warn", "reason": "상태 수집 실패" } },
  "drives": { "bm-05/7": { "state": "failed", "reason": "읽기 오류 반복", "wearPct": 61, "tempC": 58 } },
  "vms": { "data-db-1": { "state": "ok", "cpuPct": 41, "memPct": 80 } },
  "buckets": { "warehouse": { "usedTB": 64 } }
}
```

`state`는 `ok`, `warn`, `failed`, `healing`, `off` 중 하나입니다. 디스크 키는 `서버/슬롯`입니다.

값을 가져올 만한 곳:

- 디스크 온라인 여부, 복구 상태, 세트 번호: `mc admin info --json <alias>`
- NVMe 수명, 온도, 오류: 각 서버의 `nvme smart-log -o json /dev/nvmeXn1` 또는 `smartctl -a -j`
- 버킷 사용량: `mc du --json` 또는 MinIO Prometheus 지표
- VM 사용률: VM 플랫폼 API 또는 Prometheus

이 값들을 `status.json`으로 바꾸는 수집 스크립트는 들어 있지 않습니다.

## 알아둘 점

- **MinIO 세트 배치는 추정값입니다.** 슬롯 순으로 서버를 돌며 채운다고 가정합니다. `mc admin info`의 세트 번호와 다르면 `status.json`의 디스크 항목에 `"setIndex": 0`처럼(0부터) 적어 주세요. 이 값이 틀리면 "몇 개 더 고장 나도 동작"도 틀립니다.
- 안전 여유는 쓰기 기준입니다. 고장, 복구 중, 꺼진 디스크를 모두 잃은 것으로 셉니다.
- 저장 가능 용량은 디스크 용량에서 패리티만 뺀 값이라 실제보다 조금 크게 나옵니다.
- 버킷은 여러 디스크에 나뉘어 저장되므로 특정 디스크를 특정 파트에 연결하지 않습니다.

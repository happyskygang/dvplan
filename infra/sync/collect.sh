#!/bin/sh
# 각 시스템의 상태를 읽기 전용으로 받아 RAW에 저장하고 sync.py를 실행한다. cron에서 1분마다 돌린다.
# 쓰는 항목만 값을 채운다. 비워 두면 건너뛴다.
# 설정은 이 파일 대신 ~/.infra-collect.env에 적어도 된다 (저장소에 올라가지 않는다).
RAW="$HOME/.infra-raw"      # 원본에는 내부 정보가 들어 있으므로 웹에서 보이는 폴더에 두지 않는다
OUT=""                      # 결과를 쓸 폴더. 비우면 infra/
K8S_CONTEXT=""              # 베어메탈 k8s의 kubectl context
K8S_CI_CONTEXT=""           # 자체 CI k8s의 kubectl context
MINIO_ALIAS=""              # mc alias 이름
VM_SITE_URL=""              # VM 사이트의 목록 API 주소. 인증 헤더는 ~/.infra-vm-site.header 파일에 적는다
PROM=""                     # 예: http://prometheus.example:9090
SMART_HOSTS=""              # smartctl을 실행할 서버들. 예: "bm-04 bm-05" (ssh 키와 sudo smartctl 권한 필요)
CPU_QUERY='100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))'
MEM_QUERY='100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)'
BUCKET_QUERY='max by (bucket) (minio_bucket_usage_total_bytes)'

[ -f "$HOME/.infra-collect.env" ] && . "$HOME/.infra-collect.env"
HERE=$(cd "$(dirname "$0")" && pwd)
umask 077
mkdir -p "$RAW" || exit 1
mkdir "$RAW/.lock" 2>/dev/null || { echo "이미 실행 중입니다. 아니라면 $RAW/.lock 폴더를 지우세요" >&2; exit 1; }
trap 'rmdir "$RAW/.lock"' EXIT
trap 'exit 1' INT TERM

# 성공했을 때만 바꾼다. 실패하면 이전 파일이 남고, 10분이 지나면 화면에 "수집이 멈췄습니다"가 나온다
save() {
  name=$1; shift
  if "$@" > "$RAW/$name.tmp" && head -c 1 "$RAW/$name.tmp" | grep -q '[[{]'; then   # 로그인 페이지 같은 JSON 아닌 응답은 버린다
    mv "$RAW/$name.tmp" "$RAW/$name.json"
  else rm -f "$RAW/$name.tmp"; echo "수집 실패: $name" >&2; fi
}
prom() { save "$1" curl -fsS -m 15 -G "$PROM/api/v1/query" --data-urlencode "query=$2"; }

[ -n "$K8S_CONTEXT" ] && save k8s kubectl --context "$K8S_CONTEXT" --request-timeout=15s get nodes,pods -A -o json
[ -n "$K8S_CI_CONTEXT" ] && save k8s-ci kubectl --context "$K8S_CI_CONTEXT" --request-timeout=15s get nodes -o json
[ -n "$MINIO_ALIAS" ] && save minio mc admin info --json "$MINIO_ALIAS"
if [ -n "$VM_SITE_URL" ]; then   # 토큰이 프로세스 목록에 보이지 않도록 파일로 넘긴다
  if [ -f "$HOME/.infra-vm-site.header" ]; then save vm-site curl -fsS -m 30 -H "@$HOME/.infra-vm-site.header" "$VM_SITE_URL"
  else save vm-site curl -fsS -m 30 "$VM_SITE_URL"; fi
fi
if [ -n "$PROM" ]; then
  prom prom-vm-cpu "$CPU_QUERY"; prom prom-vm-mem "$MEM_QUERY"; prom prom-bucket "$BUCKET_QUERY"
fi
for h in $SMART_HOSTS; do   # smartctl은 경고만 있어도 0이 아닌 값으로 끝나므로 true로 마친다
  save "smart-$h" ssh -n -o BatchMode=yes -o ConnectTimeout=5 "$h" 'for d in /dev/nvme*n1; do sudo -n smartctl -a -j "$d"; done; true'
done

if [ -n "$OUT" ]; then python3 "$HERE/sync.py" --raw "$RAW" --out "$OUT"; else python3 "$HERE/sync.py" --raw "$RAW"; fi

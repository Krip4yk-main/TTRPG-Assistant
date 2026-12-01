#!/bin/bash
# Архів логів у R2/B2 зберігаємо 180 днів (так обіцяє політика приватності): старіші файли
# видаляємо раз на добу. `logs-prune.sh once` — разовий прогін. `set -x` заборонено: показав би ключі.
# Документація: docs/ops/logging.md.
set -euo pipefail

# shellcheck source=backup-lib.sh
. "$(dirname "$0")/backup-lib.sh"

LOG_ARCHIVE_MAX_AGE=180d

# Без повного набору змінних чи з порожнім префіксом нічого не видаляємо.
require_archive() {
  local v prefix
  for v in LOG_ARCHIVE_BUCKET LOG_ARCHIVE_ENDPOINT LOG_ARCHIVE_ACCESS_KEY_ID LOG_ARCHIVE_SECRET_ACCESS_KEY; do
    [ -n "${!v:-}" ] || die "$v is not set"
  done
  prefix="${LOG_ARCHIVE_PREFIX:-logs}"
  prefix="${prefix%/}"
  [ -n "$prefix" ] || die "LOG_ARCHIVE_PREFIX must not be empty"
  REMOTE="archive:$LOG_ARCHIVE_BUCKET/$prefix"
  export RCLONE_CONFIG=/dev/null
  export RCLONE_CONFIG_ARCHIVE_TYPE=s3
  export RCLONE_CONFIG_ARCHIVE_PROVIDER=Other
  export RCLONE_CONFIG_ARCHIVE_ENDPOINT="$LOG_ARCHIVE_ENDPOINT"
  export RCLONE_CONFIG_ARCHIVE_ACCESS_KEY_ID="$LOG_ARCHIVE_ACCESS_KEY_ID"
  export RCLONE_CONFIG_ARCHIVE_SECRET_ACCESS_KEY="$LOG_ARCHIVE_SECRET_ACCESS_KEY"
  export RCLONE_CONFIG_ARCHIVE_REGION="${LOG_ARCHIVE_REGION:-auto}"
  export RCLONE_CONFIG_ARCHIVE_NO_CHECK_BUCKET=true
}

# Лише файли збирача (date=РРРР-ММ-ДД/*.log.gz): решти бакета, зокрема бекапів, не чіпаємо.
prune() {
  local rc=0
  rclone delete --stats 0 --use-server-modtime --min-age "$LOG_ARCHIVE_MAX_AGE" \
    --include '/date=*/*.log.gz' "$REMOTE" || rc=$?
  # 3 — «каталог не знайдено»: архів ще порожній.
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 3 ]; then
    log "ERROR: log archive prune failed (rclone exit $rc)" >&2
    return 1
  fi
  log "log archive pruned (older than $LOG_ARCHIVE_MAX_AGE removed)"
}

require_archive
if [ "${1:-}" = "once" ]; then
  prune
  exit 0
fi
trap 'log "log archive prune stopped"; exit 0' TERM INT
while true; do
  prune || true
  sleep 86400 &
  wait $! || true
done

#!/bin/bash
# Зашифрований бекап БД: mysqldump | gzip | openssl enc → $BACKUP_DIR/nri-YYYY-MM-DDTHHMMZ.sql.gz.enc
# Незашифрований дамп не торкається диска: усе йде одним пайпом.
# Ротація: 30 щоденних у $BACKUP_DIR + 12 місячних у $BACKUP_DIR/monthly (перша копія місяця —
# зазвичай 1-го числа; повторний запуск копію не дублює). Каталог weekly/ зі старої схеми
# не чіпаємо й не наповнюємо.
# Копія поза сервером — rclone у Cloudflare R2 (S3-API): daily/ 30 днів, monthly/ 365 днів.
# Документація: docs/ops/backups.md. `set -x` тут заборонено — він би показав секрети.
set -euo pipefail

# shellcheck source=backup-lib.sh
. "$(dirname "$0")/backup-lib.sh"

KEEP_DAILY=30
KEEP_MONTHLY=12
REMOTE_DAILY_MAX_AGE=30d
REMOTE_MONTHLY_MAX_AGE=365d

require_passphrase
make_mysql_cnf

PARTIAL=""
cleanup() {
  if [ -n "$PARTIAL" ] && [ -f "$PARTIAL" ]; then
    rm -f -- "$PARTIAL"
  fi
  cleanup_work_dir
}
trap cleanup EXIT

require_writable_dir
umask 077
clean_stale_partials

NAME="nri-$(date -u +%Y-%m-%dT%H%MZ).sql.gz.enc"
TARGET="$BACKUP_DIR/$NAME"
PARTIAL="$BACKUP_DIR/.$NAME.partial"

log "backup started: $NAME"
# Кількість рядків на мить бекапу (просто перед знімком) — для restore-check; не вийшло — бекап однаково робимо.
COUNTS="$(table_counts "$BACKUP_DB_NAME")" || { COUNTS=""; log "WARN: row counts not saved"; }
mysqldump --defaults-extra-file="$MYSQL_CNF" \
  --single-transaction --routines --triggers \
  --no-tablespaces --set-gtid-purged=OFF \
  "$BACKUP_DB_NAME" \
  | gzip -c \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -out "$PARTIAL"

# Швидка перевірка цілісності: файл розшифровується, gzip-потік цілий. Перед нею оновлюємо
# mtime: довга перевірка не пише в .partial, і clean_stale_partials паралельного запуску
# не має прийняти його за застарілий.
touch -- "$PARTIAL"
openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in "$PARTIAL" | gzip -t \
  || die "integrity check of the new backup failed"

mv -- "$PARTIAL" "$TARGET"
PARTIAL=""
log "backup written: $TARGET ($(wc -c <"$TARGET") bytes)"
[ -n "$COUNTS" ] && printf '%s\n' "$COUNTS" >"$TARGET.counts"

local_monthly_copy "$NAME"

rotate_dir "$BACKUP_DIR" "$KEEP_DAILY"
rotate_dir "$BACKUP_DIR/monthly" "$KEEP_MONTHLY"

# Копія поза сервером. Налаштування rclone — лише зі змінних оточення (не з аргументів).
S3_VARS="R2_ACCOUNT_ID R2_BACKUP_BUCKET R2_BACKUP_ACCESS_KEY_ID R2_BACKUP_SECRET_ACCESS_KEY"
set_count=0
missing=""
for v in $S3_VARS; do
  if [ -n "${!v:-}" ]; then
    set_count=$((set_count + 1))
  else
    missing="$missing $v"
  fi
done

if [ "$set_count" -eq 0 ]; then
  log "WARN: off-site copy disabled (R2_* not set) — backup kept locally only"
  exit 0
fi
if [ -n "$missing" ]; then
  die "off-site copy misconfigured, missing:$missing (local backup is kept)"
fi

export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_OFFSITE_TYPE=s3
export RCLONE_CONFIG_OFFSITE_PROVIDER=Cloudflare
export RCLONE_CONFIG_OFFSITE_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
export RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="$R2_BACKUP_ACCESS_KEY_ID"
export RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="$R2_BACKUP_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_OFFSITE_REGION=auto
# Ключ R2 з доступом лише до одного бакета не може його створювати/перевіряти.
export RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET=true

REMOTE="offsite:$R2_BACKUP_BUCKET/nri"
rclone copyto --stats 0 "$TARGET" "$REMOTE/daily/$NAME" \
  || die "off-site upload failed (local backup is kept)"
log "off-site copy uploaded: daily/$NAME"

# Місячна копія: лише якщо за цей місяць у monthly/ ще нічого немає (див. monthly_copy_needed).
# Помилку переліку не ховаємо: WARN і пропуск місячної копії цього разу (без дубля навмання).
# Код 3 rclone — «каталог не знайдено» (monthly/ ще порожній) — це «копії немає».
MONTH="$(backup_month "$NAME")"
remote_rc=0
remote_list="$(rclone lsf --stats 0 --files-only --include "nri-${MONTH}-*.sql.gz.enc" "$REMOTE/monthly")" \
  || remote_rc=$?
if [ "$remote_rc" -eq 3 ]; then
  remote_list=""
  remote_rc=0
fi
if [ "$remote_rc" -ne 0 ]; then
  log "WARN: off-site monthly listing failed (rclone exit $remote_rc) — monthly upload skipped this run"
else
  remote_have=no
  if [ -n "$remote_list" ]; then
    remote_have=yes
  fi
  if monthly_copy_needed "$NAME" "$remote_have"; then
    rclone copyto --stats 0 "$TARGET" "$REMOTE/monthly/$NAME" \
      || die "off-site monthly upload failed (local backup is kept)"
    log "off-site monthly copy uploaded: monthly/$NAME"
  fi
fi

rclone delete --stats 0 --min-age "$REMOTE_DAILY_MAX_AGE" --include 'nri-*.sql.gz.enc' "$REMOTE/daily" \
  || die "off-site rotation (daily) failed"
rclone delete --stats 0 --min-age "$REMOTE_MONTHLY_MAX_AGE" --include 'nri-*.sql.gz.enc' "$REMOTE/monthly" \
  || die "off-site rotation (monthly) failed"
# Файли в корені з попередньої схеми (План 13): лише корінь, без підкаталогів.
rclone delete --stats 0 --max-depth 1 --min-age "$REMOTE_DAILY_MAX_AGE" --include 'nri-*.sql.gz.enc' "$REMOTE" \
  || die "off-site rotation (legacy root) failed"
log "off-site rotation done (daily >$REMOTE_DAILY_MAX_AGE, monthly >$REMOTE_MONTHLY_MAX_AGE removed)"
log "backup finished"

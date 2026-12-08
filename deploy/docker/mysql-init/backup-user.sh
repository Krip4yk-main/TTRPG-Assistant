#!/bin/sh
# Користувач MySQL `backup` для сервісу бекапів (docs/ops/backups.md) з мінімальними правами. Образ mysql виконує
# це лише при першому запуску з порожньою БД; пароль — BACKUP_DB_PASSWORD (hex, без лапок), SQL іде через stdin.
if [ -z "${BACKUP_DB_PASSWORD:-}" ]; then
  echo 'backup-user.sh: BACKUP_DB_PASSWORD is empty, skipping' >&2
  return 0 2>/dev/null || exit 0
fi
docker_process_sql --database=mysql <<SQL
CREATE USER IF NOT EXISTS 'backup'@'%' IDENTIFIED BY '${BACKUP_DB_PASSWORD}';
GRANT SELECT, LOCK TABLES, SHOW VIEW, TRIGGER ON \`nri\`.* TO 'backup'@'%';
GRANT SHOW_ROUTINE ON *.* TO 'backup'@'%';
GRANT ALL PRIVILEGES ON \`nri\_restore\_check\`.* TO 'backup'@'%';
SQL
echo 'backup-user.sh: user backup created'

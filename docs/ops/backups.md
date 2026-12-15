# Бекапи БД

Сервіс `backup` у `docker-compose.prod.yml` (образ з `scripts/ops/Dockerfile.backup`, скрипти в `scripts/ops/`).

## Що і коли

- **Щодня о 03:30 UTC** — дамп БД `nri` (`mysqldump --single-transaction --routines --triggers`) → `gzip` → `openssl enc -aes-256-cbc -pbkdf2` одним пайпом. Незашифрований дамп на диск не пишеться ніколи. Файл `nri-YYYY-MM-DDTHHMMZ.sql.gz.enc` у volume `backups`.
- Якщо контейнер стартував після 03:30, а сьогоднішнього бекапу ще немає, бекап робиться одразу. Якщо бекап не вдався, наступна спроба буде наступного дня (у лозі `ERROR`).
- **Локальна ротація:** 30 останніх щоденних у корені volume + 12 місячних у `monthly/` (перша копія місяця: зазвичай бекап 1-го числа, інакше перший наявний; повторний запуск за той самий місяць копію не дублює). Стара папка `weekly/` зі схеми 7+4 скриптом більше не наповнюється й не чиститься; якщо вона є, її можна видалити вручну.
- **Копія поза сервером:** Cloudflare R2 (S3-API, безкоштовний план) через `rclone`, префікс `<R2_BACKUP_BUCKET>/nri/`: `daily/` (файли старші за 30 днів видаляються) і `monthly/` (та сама логіка «перша копія місяця», видаляються старші за 365 днів; якщо перелік `monthly/` не вдався, у лозі `WARN: off-site monthly listing failed`, і місячну копію цього разу пропущено — наступний запуск її докладе). Старі файли в корені `nri/` (План 13) видаляються за правилом 30 днів. Якщо `R2_*` не задано, бекап лишається тільки локально, а в лозі буде `WARN: off-site copy disabled`. Якщо задано лише частину змінних, це `ERROR` і ненульовий код (локальний бекап при цьому зберігається).
- **Обсяг:** дамп ≈3,8 МБ, після gzip ≈0,4 МБ. Повний набір (30 щоденних + 12 місячних) ≈17 МБ локально й стільки ж віддалено, тобто безкоштовних 10 ГБ R2 вистачає з величезним запасом (ліміти й операції — у [logging.md](logging.md#безкоштовний-план-r2)).
- **Недописані файли:** бекап пишеться в `.nri-…partial` і перейменовується лише після перевірки цілісності. `.partial`, що лишився від обірваного запуску (kill, OOM, вимкнення сервера) і не змінювався понад 10 хв, видаляється на старті наступного бекапу (у лозі `removed stale partial`).
- **Зупинка сервісу** (`docker compose stop`, оновлення) чекає до 10 хв (`stop_grace_period`), щоб бекап, що вже йде, завершився.
- **Щонеділі о 04:30 UTC** — перевірка відновлення (див. нижче).
- `BACKUP_ENABLED=false` (dev-сервер, див. [environments.md](environments.md)): сервіс пише `backups disabled` і простоює без помилок; бекапів немає.
- Без `BACKUP_PASSPHRASE` сервіс не робить нічого: помилка в лозі й ненульовий код (fail closed).

Логи: `docker compose -f docker-compose.prod.yml logs backup`.

## Користувач MySQL `backup`

Root не використовується. Створіть користувача один раз (пароль — значення `BACKUP_DB_PASSWORD`; без символів `"`, `\` і переносу рядка):

```sql
CREATE USER 'backup'@'%' IDENTIFIED BY '<пароль>';
-- дамп
GRANT SELECT, LOCK TABLES, SHOW VIEW, TRIGGER ON `nri`.* TO 'backup'@'%';
GRANT SHOW_ROUTINE ON *.* TO 'backup'@'%';   -- лише читання визначень процедур (--routines)
-- перевірка відновлення: тільки тимчасова БД (`\_` — буквальне підкреслення, а не шаблон)
GRANT ALL PRIVILEGES ON `nri\_restore\_check`.* TO 'backup'@'%';
```

Виконати можна так (пароль root береться з оточення контейнера `mysql` і в аргументи не потрапляє):

```sh
docker compose -f docker-compose.prod.yml exec mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot'
```

## Бакет у Cloudflare R2 (безкоштовно)

Бекапи й [архів логів](logging.md) лежать в одному акаунті Cloudflare R2, але в **різних бакетах**, щоб ключ збирача логів не мав доступу до бекапів. Безкоштовного плану (10 ГБ) вистачає на обидва; Cloudflare може попросити прив'язати картку для активації R2.

1. Dashboard → R2 → **Create bucket**, наприклад `nri-backups`; Location — Automatic або підказка Western Europe. Правило життєвого циклу тут не потрібне: старі копії видаляє сам скрипт (30 / 365 днів).
2. ID акаунта — R2 → Account details (32 символи) → `R2_ACCOUNT_ID`. Адреса S3-API складається сама: `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`, регіон `auto`.

### Ключі R2

R2 → **Manage API tokens** → Create API token. Кожен ключ — лише для потрібних бакетів («Apply to specific buckets only»); Access Key ID і Secret Access Key показуються один раз.

| Ключ          | Дозвіл              | Бакети          | Кому                                     |
| ------------- | ------------------- | --------------- | ---------------------------------------- |
| `R2_BACKUP_*` | Object Read & Write | бекапів         | контейнер `backup` (кореневий `.env`)    |
| `R2_LOGS_*`   | Object Read & Write | логів           | Vector і `logs-prune` (кореневий `.env`) |
| `R2_READ_*`   | Object Read only    | бекапів і логів | бекенд, перевірки стану (`backend/.env`) |

## Змінні (кореневий `.env`, див. `.env.template`)

`BACKUP_PASSPHRASE`, `BACKUP_DB_USER` (за замовчуванням `backup`), `BACKUP_DB_PASSWORD`, `R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY`.

Збережіть копію `BACKUP_PASSPHRASE` поза сервером (наприклад, у менеджері паролів), бо без неї бекапи не розшифрувати.

## Ручні команди

```sh
# бекап зараз
docker compose -f docker-compose.prod.yml run --rm backup backup
# перевірка відновлення зараз
docker compose -f docker-compose.prod.yml run --rm backup restore-check
# список локальних бекапів
docker compose -f docker-compose.prod.yml run --rm --entrypoint ls backup -l /backups /backups/monthly
```

## Перевірка відновлення

`restore-check` бере найсвіжіший щоденний бекап (з кореня volume, `monthly/` не чіпає), розшифровує його й розгортає в тимчасову БД `nri_restore_check` на тому ж MySQL. Потім порівнює кількість рядків у `users`, `games`, `game_members`, `game_sessions`, `notifications` з тими, що бекап зберіг на мить створення (файл `<бекап>.counts` поруч; у бекапів, зроблених до 2026-12-15, його немає — тоді з живою БД) (допуск ±1 %, але не менше ±5 рядків), друкує `OK`/`FAIL` по кожній таблиці й підсумок `restore-check OK|FAIL`. Тимчасова БД видаляється на виході за будь-якого результату. Якщо результат `FAIL`, код виходу ненульовий.

## Відновлення вручну

Зупиніть застосунок, щоб він не писав у БД під час відновлення:

```sh
docker compose -f docker-compose.prod.yml stop backend bot
```

З локального volume. Розшифрований потік іде пайпом прямо в `mysql` і на диск не потрапляє:

```sh
F=nri-2026-01-01T0330Z.sql.gz.enc   # потрібний файл (або monthly/<файл>)
docker compose -f docker-compose.prod.yml run --rm -T --entrypoint sh backup -c \
  "openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in /backups/$F | gzip -dc" \
  | docker compose -f docker-compose.prod.yml exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot nri'
docker compose -f docker-compose.prod.yml start backend bot
```

З копії в R2 (на будь-якій машині з OpenSSL ≥ 1.1.1): завантажте файл з дашборда бакета (R2 → бакет бекапів → Objects → `nri/daily/` або `nri/monthly/`), задайте `BACKUP_PASSPHRASE` в оточенні й виконайте:

```sh
openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in nri-...sql.gz.enc | gzip -dc | mysql -h <хост> -u <користувач> -p nri
```

Дамп не містить `CREATE DATABASE`/`USE`, тому його можна розгорнути в будь-яку БД.

# Продакшен на Docker Swarm (Плани 72, 76)

Прод — один сервер (VPS на Webdock) з Docker Swarm. Сервер готує й розгортає репозиторій Кейна
[KaneVrex/ttrpg-ops](https://github.com/KaneVrex/ttrpg-ops): плейбук `app.yml` кожні 3 хв забирає нашу гілку
`deploy` і, якщо там новий коміт, розгортає стек. Ручного підтвердження немає — пуш у `main` за кілька хвилин
опиняється на проді (повністю автономний GitOps), тож у `main` потрапляє лише перевірене на беті.

## Як це працює

1. Пуш у `main` → `.github/workflows/deploy.yml` збирає чотири образи (`ttrpg-backend`, `ttrpg-bot`,
   `ttrpg-frontend`, `ttrpg-backup`) і в job `prod-files` **одним комітом** пише в гілку `deploy` теку
   `deploy/prod/` (План 76, формат Кейна):
   - `images.yaml` — дайджести цієї збірки;
   - `stack.swarm.yml` і `mysql-init/` — з репозиторію (`deploy/docker/`);
   - `.env`, `backend/.env`, `bot/.env`, `cloudflared/.env` — значення із середовища GitHub `Production`,
     зашифровані SOPS під публічний age-ключ сервера (розшифрувати може лише сервер).

   Сервер стежить лише за комітами, що змінюють `deploy/prod/`; коміти беті (`deploy/images.yaml`) його не чіпають.

2. Сервер розгортає стек кроками, кожен перевіряє здоров'я: дамп БД → `mysql` і `redis` → `migrate` (до кінця) →
   `backend`, `bot`, `frontend`, `backup` → `cloudflared`. Сервіс, що не став здоровим, Swarm відкочує; коміт, що
   не вдався 3 рази, сервер більше не пробує до нового коміту.
3. Відкат, відновлення БД — вручну на сервері, команди в README репозиторію Кейна
   (`version=previous`, `restore_db=latest` тощо).

**Вхід** — лише тунель Cloudflare. Маршрути тунелю (по порядку): `/api/internal` → 404; `/api`, `/socket.io`,
`/sitemap.xml`, `/robots.txt` → `http://backend:3000`; решта → `http://frontend:8080`. Між клієнтом і бекендом один
проксі, тому `TRUST_PROXY=1`. Прев'ю посилань для ботів і готові сторінки для пошуковиків віддає nginx фронтенду
(`BACKEND_URL=http://backend:3000` у стеку): за user agent він переписує шлях на `/api/og/…` чи `/api/seo/…` і передає
бекенду з адресою клієнта з `CF-Connecting-IP`. Правила переписування в Cloudflare для цього не потрібні.
Плюс «Always Use HTTPS».

**Кеш статики.** Файли з хешем у назві (`.js`, `.css`, шрифти, зокрема тексти сайту — вони теж чанк) Cloudflare кешує на рік,
а nginx віддає стисненими. JSON Cloudflare сам не кешує, тому нічого важкого, потрібного для першого екрана, не кладемо
в `.json`. Радимо Caching → Tiered Cache → Smart: після релізу файл береться із сервера раз, а не для кожного дата-центру.

**Мережі**: внутрішні `entry` (cloudflared → backend, frontend), `botnet`, `db`, `cache`; кожному, хто ходить
назовні, — свій вихід (`backend-out`, `bot-out`, `backup-out`, `cloudflared-out`). У mysql, redis і frontend виходу
немає. Кожен контейнер: корінь лише для читання, без capabilities, ліміти пам'яті, CPU й процесів.

**Логи й метрики** — стек Кейна на тому ж сервері (Alloy → Loki 180 днів і Mimir 60 днів, обидва в R2; Grafana за
Cloudflare Access). Наші контейнери пишуть у журнал системи (`journald`); Vector і архів логів у R2 на проді не
потрібні. Збирач Кейна через свій воротар у мережі `ttrpg-metrics` читає бекенд (`/api/health`, `/metrics` у форматі
Prometheus, порт 3000) і `cloudflared` (`:2000/metrics`).

**Бекапи** — сервіс `backup` від імені користувача MySQL `backup`. Його створює `mysql-init/backup-user.sh` при
першому запуску з порожньою БД (пароль — `BACKUP_DB_PASSWORD`), ручних кроків немає.

## Правила для файлу стека

Плейбук перевіряє їх і зупиняє деплой ще до змін (і тест `scripts/swarm-env.test.mjs` — ще в CI):

- томи лише іменовані або tmpfs, жодного шляху хоста; без `cap_add`, `network_mode`, host-мереж;
- `env_file` лише `backend/.env`, `bot/.env`, `cloudflared/.env`; `${…}` у стеку — лише з кореневого `.env`
  (перелік `ROOT` у `scripts/swarm-env.mjs`);
- образи застосунку — `ghcr.io/krip4yk-main/ttrpg-<назва>` (тег не важить: сервер ставить дайджест), сторонні —
  з дайджестом `@sha256:…`;
- назви `mysql`, `redis`, `migrate`, `backend`, `backup` важливі: плейбук звертається до них (дамп, відновлення).

Нове налаштування застосунку: додати його назву в `scripts/swarm-env.mjs` (потрібний файл) і в крок
«The env files, encrypted for the server» у `deploy.yml` — тест перевіряє, що переліки збігаються зі
змінними бекенду й бота.

## Разове налаштування (власник)

1. **Середовище GitHub `Production`** (Settings → Environments → New environment). У Deployment branches —
   лише `main`. Значення — як secrets (несекретні можна як variables):

   | Назва                                                                                         | Що це                                                                                                                                                          |
   | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `MYSQL_ROOT_PASSWORD`, `MYSQL_PASSWORD`                                                       | паролі БД: `openssl rand -hex 24` кожен                                                                                                                        |
   | `MYSQL_USER`                                                                                  | ім'я користувача застосунку в БД, напр. `nri`                                                                                                                  |
   | `IDENTITY_PEPPER`, `INTERNAL_API_KEY`                                                         | `openssl rand -hex 32` кожен; **pepper не змінювати після запуску**                                                                                            |
   | `CALENDAR_IMPORT_KEY`                                                                         | `openssl rand -base64 32` (імпорт календарів)                                                                                                                  |
   | `PUBLIC_BASE_URL`                                                                             | `https://<домен проду>`                                                                                                                                        |
   | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `OWNER_TELEGRAM_ID`                            | прод-бот і ваш Telegram ID                                                                                                                                     |
   | `TUNNEL_TOKEN`                                                                                | токен тунелю сайту (крок 2)                                                                                                                                    |
   | `BACKUP_DB_PASSWORD`                                                                          | пароль користувача MySQL `backup` (створюється сам): `openssl rand -hex 24`                                                                                    |
   | `BACKUP_PASSPHRASE`                                                                           | пароль шифрування бекапів: `openssl rand -base64 32`, **зберегти окремо**                                                                                      |
   | `R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY` | R2 для бекапів (запис)                                                                                                                                         |
   | `R2_READ_ACCESS_KEY_ID`, `R2_READ_SECRET_ACCESS_KEY`                                          | R2 лише на читання (стан сервісів)                                                                                                                             |
   | решта необов'язкові                                                                           | `GOOGLE_*`, `DISCORD_*`, `TELEGRAM_CLIENT_*`, `TELEGRAM_GAMES_CHANNEL_*`, `PUBLIC_CONTACT_EMAIL`, `LEGAL_OWNER_*`, `HEALTH_TOKEN`, `CLOUDFLARE_PROXIED=true` … |

   Без обов'язкових (`MYSQL_*`, `BACKUP_DB_PASSWORD`, `PUBLIC_BASE_URL`, `IDENTITY_PEPPER`, `INTERNAL_API_KEY`,
   `TELEGRAM_BOT_TOKEN`, `TUNNEL_TOKEN`) збірка `main` зупиняється з переліком назв, що бракують.

2. **Тунель Cloudflare**: Networking → Tunnels → Create (Cloudflared) → токен у `TUNNEL_TOKEN`. Маршрути — як у
   «Як це працює» вище.
3. **Age-ключ сервера**: Кейн після першого `host.yml` дає публічний ключ (`age1…`, не секрет) → вписати в
   `SERVER_AGE_KEY` job `prod-files` у `deploy.yml` (вписано 2026-12-08). Порожній — `main` пише лише дайджести; заданий — бракує обов'язкового секрету в `Production` → збірка `main` падає з назвою секрету.
4. Пакети `ttrpg-*` на ghcr.io — публічні (сервер тягне образи без входу).

## Перевірка стека локально

```sh
docker swarm init
docker network create -d overlay --attachable ttrpg-metrics
# env-файли з тестовими значеннями поруч зі стеком, потім кроками, як плейбук:
docker stack deploy --detach=false -c stack.swarm.yml ttrpg
```

Бот і `cloudflared` без справжніх токенів не стартують — для локальної перевірки їх можна прибрати зі стека.

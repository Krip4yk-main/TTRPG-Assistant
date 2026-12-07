# Продакшен на Docker Swarm (План 72)

Прод — один сервер (VPS на Webdock) з Docker Swarm. Сервер готує й розгортає репозиторій Кейна
[KaneVrex/ttrpg-ops](https://github.com/KaneVrex/ttrpg-ops): плейбук `app.yml` кожні 3 хв забирає нашу гілку
`deploy` і, якщо там новий коміт, розгортає стек. Ручного підтвердження немає — пуш у `main` за кілька хвилин
опиняється на проді (повністю автономний GitOps), тож у `main` потрапляє лише перевірене на беті.

## Як це працює

1. Пуш у `main` → `.github/workflows/deploy.yml` збирає чотири образи (`ttrpg-backend`, `ttrpg-bot`,
   `ttrpg-frontend`, `ttrpg-backup`) і в job `prod-files` **одним комітом** пише в гілку `deploy`:
   - `deploy/images-prod.yaml` — дайджести цієї збірки;
   - `deploy/docker/stack.swarm.yml` — файл стека з репозиторію (`deploy/docker/stack.swarm.yml`);
   - `deploy/docker/.env`, `backend/.env`, `bot/.env`, `cloudflared/.env` — значення із середовища GitHub
     `Production`, зашифровані SOPS під публічний age-ключ сервера (розшифрувати може лише сервер).
2. Сервер розгортає стек кроками, кожен перевіряє здоров'я: `mysql` і `redis` → дамп БД → `migrate` (до кінця) →
   `backend`, `bot`, `frontend`, `backup`, `metrics-gate` → `cloudflared`. Сервіс, що не став здоровим,
   Swarm відкочує; коміт, що не вдався 3 рази, сервер більше не пробує до нового коміту.
3. Відкат, відновлення БД — вручну на сервері, команди в README репозиторію Кейна
   (`version=previous`, `restore_db=latest` тощо).

Вхід на сайт — лише тунель Cloudflare: `cloudflared` → `frontend:8080`. nginx фронтенду сам передає бекенду
`/api`, `/socket.io`, `/sitemap.xml`, `/robots.txt` і прев'ю посилань для ботів (Telegram, Discord…), а
`/api/internal` ззовні — 404 (`frontend/nginx.conf`, змінна `BACKEND_URL`). Між клієнтом і бекендом два
проксі, тому `TRUST_PROXY=2`.

Моніторинг (Loki, Mimir, Grafana) — стек Кейна на тому ж сервері. Наш `metrics-gate` у мережі `ttrpg-metrics`
пропускає до бекенду лише `/api/health` і `/api/health/live`.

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
   | `BACKUP_PASSPHRASE`                                                                           | пароль шифрування бекапів: `openssl rand -base64 32`, **зберегти окремо**                                                                                      |
   | `R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY` | R2 для бекапів (запис)                                                                                                                                         |
   | `R2_READ_ACCESS_KEY_ID`, `R2_READ_SECRET_ACCESS_KEY`, `R2_LOGS_BUCKET`                        | R2 лише на читання (стан сервісів)                                                                                                                             |
   | решта необов'язкові                                                                           | `GOOGLE_*`, `DISCORD_*`, `TELEGRAM_CLIENT_*`, `TELEGRAM_GAMES_CHANNEL_*`, `PUBLIC_CONTACT_EMAIL`, `LEGAL_OWNER_*`, `HEALTH_TOKEN`, `CLOUDFLARE_PROXIED=true` … |

   Без обов'язкових (`MYSQL_*`, `PUBLIC_BASE_URL`, `IDENTITY_PEPPER`, `INTERNAL_API_KEY`, `TELEGRAM_BOT_TOKEN`,
   `TUNNEL_TOKEN`) збірка `main` зупиняється з переліком назв, що бракують.

2. **Тунель Cloudflare**: Zero Trust → Networks → Tunnels → Create (Cloudflared) → скопіювати токен у
   `TUNNEL_TOKEN`. Public hostname: `<домен проду>` → Service `HTTP`, URL `frontend:8080`.
3. **Age-ключ сервера**: Кейн після першого `host.yml` дає публічний ключ (`age1…`, не секрет) → вписати в
   `SERVER_AGE_KEY` job `prod-files` у `deploy.yml`. Доки він порожній, `main` пише лише дайджести, як раніше.
4. Пакети `ttrpg-*` на ghcr.io — публічні (сервер тягне образи без входу).

## Перевірка стека локально

```sh
docker swarm init
docker network create -d overlay --attachable ttrpg-metrics
# env-файли з тестовими значеннями поруч зі стеком, потім кроками, як плейбук:
docker stack deploy --detach=false -c stack.swarm.yml ttrpg
```

Бот і `cloudflared` без справжніх токенів не стартують — для локальної перевірки їх можна прибрати зі стека.

# Кластер: образи, налаштування, розкатка (для Кейна)

Документ описує, що саме кластер бере з цього репозиторію й що треба налаштувати на його боці. Налаштування серверів задаються змінними середовища: у dev-кластері — з кластера й середовища GitHub (див. «Налаштування dev-кластера»), на сервері з compose — з `.env`-файлів.

## Гілки й середовища

| Гілка  | Середовище        | Теги образів | Файл дайджестів (гілка `deploy`) |
| ------ | ----------------- | ------------ | -------------------------------- |
| `beta` | dev-кластер, бета | `beta-<sha>` | `deploy/images.yaml`             |
| `main` | prod              | `prod-<sha>` | `deploy/images-prod.yaml`        |

Увесь код потрапляє в `beta`, у `main` — пізніше з беті. Обидві гілки збирає один воркфлоу `.github/workflows/deploy.yml`.
Фронтенд у двох гілках **зібраний по-різному** (банер «Тестове середовище», прихований `/login/dev` лише на беті), тому образи беті й проду не взаємозамінні.

## Образи

Усі: `ghcr.io/krip4yk-main/ttrpg-<частина>`, пакети публічні. Беріть образи **лише за дайджестом** (`image@sha256:…`) з файлу дайджестів; теги (`beta-<sha>`, `prod-<sha>`) — для людей.

| Образ            | Що робить                                                                                       | Порт | Потрібен `.env`                                        |
| ---------------- | ----------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------ |
| `ttrpg-backend`  | API + воркер джобів (один процес), WebSocket `/socket.io`; той самий образ — для Job-а міграцій | 3000 | [`backend/.env.template`](../../backend/.env.template) |
| `ttrpg-bot`      | Telegram-бот (long polling, порти не слухає); ходить у бекенд по внутрішньому API               | —    | [`bot/.env.template`](../../bot/.env.template)         |
| `ttrpg-frontend` | nginx зі статикою SPA (`nginx-unprivileged`); налаштування фронтенду — з бекенду                | 8080 | не потрібен (змінні не потрібні, див. нижче)           |
| `ttrpg-backup`   | планувальник бекапів БД (довго працюючий процес); див. «Бекапи»                                 | —    | `BACKUP_*` з [`.env.template`](../../.env.template)    |

Версія сервісу вшита в усі чотири образи (`APP_VERSION`, див. [version.md](version.md)); задавати її в `.env` не треба.

Усі процеси працюють не від root. Запускайте з init-процесом (`--init` / tini), щоб сигнали та зомбі оброблялися коректно.

## Файли дайджестів

Гілка `deploy` містить ці файли й запечатані налаштування (`deploy/secrets/ttrpg-external.yaml`); робот пише їх, у `beta`/`main` вони не потрапляють. Формат однаковий (рівно чотири ключі):

```
# built from commit <sha>
backend: sha256:<64 hex>
bot: sha256:<64 hex>
frontend: sha256:<64 hex>
backup: sha256:<64 hex>
```

Бета пише лише `deploy/images.yaml`, прод — лише `deploy/images-prod.yaml`. Ключ `backup:` новий — потрібен окремий сервіс (див. «Бекапи»). Поки прод-кластер не читає `images-prod.yaml`, пуш у `main` просто нічого не змінює для нього.

Відкат: перезапустіть run воркфлоу потрібного коміту — він збере той коміт знову й запише його дайджести. Увага: якщо після цього в ту саму гілку надійшов новіший пуш, старий run буде скасовано (`cancel-in-progress`); тоді відкатуйте комітом у гілці або повторіть run, коли нових пушів немає.

## Змінні сервісів

Усе, що відрізняється між серверами (ім'я бота, провайдери входу, секрети, бекапи), — у змінних середовища відповідного сервісу (у compose — його `.env`). У збірці образів — лише середовище фронтенду, воно береться з гілки.

- **backend** — [`backend/.env.template`](../../backend/.env.template). Обов'язково: `NODE_ENV=production`, `DEPLOY_ENV=dev` (бета) або `prod`, `PUBLIC_BASE_URL=https://…` (інакше бекенд не стартує), `DATABASE_URL`, `REDIS_URL`, `IDENTITY_PEPPER`, `INTERNAL_API_KEY`, `TELEGRAM_BOT_TOKEN`/`TELEGRAM_BOT_USERNAME`, `TRUST_PROXY`, `OWNER_TELEGRAM_ID` (див. [deploy.md](deploy.md#перший-власник-платформи)). Необов'язково: `GOOGLE_*`, `DISCORD_*` (кнопки входу з'являться самі), `TELEGRAM_GAMES_CHANNEL_ID` / `TELEGRAM_GAMES_CHANNEL_URL` (Telegram-канал нових ігор, див. [telegram-channel.md](telegram-channel.md)), `CALENDAR_IMPORT_KEY`. Стан сервісів ([health.md](health.md)): `HEALTH_TOKEN` (без нього ендпоінт стану й WebSocket `/health` вимкнено), `HEALTH_FRONTEND_URL` (внутрішня адреса фронтенду для проби), `CLOUDFLARE_PROXIED`, а також Cloudflare R2: `R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_LOGS_BUCKET` (за потреби `R2_LOGS_PREFIX`) і ключ **лише на читання** `R2_READ_ACCESS_KEY_ID`/`R2_READ_SECRET_ACCESS_KEY` — усе у змінних бекенду.
- **bot** — [`bot/.env.template`](../../bot/.env.template): `TELEGRAM_BOT_TOKEN`, `BACKEND_INTERNAL_URL` (напр. `http://<сервіс-backend>:3000/api/internal`), `INTERNAL_API_KEY` дослівно як у backend, `PUBLIC_BASE_URL`. `terminationGracePeriodSeconds: 60` (типових 30 с мало): під час зупинки бот завершує звернення до Telegram і звітує бекенду (див. [telegram-channel.md](telegram-channel.md#зупинка-бота)).
- **frontend** — `.env` і змінні не потрібні: `DEPLOY_ENV` образ бере з гілки під час збірки (`dev` на беті — nginx додає `X-Robots-Tag: noindex, nofollow`; `prod` на проді). Перевизначати змінною `DEPLOY_ENV` у контейнері необов'язково.
- **backup** — [`.env.template`](../../.env.template) (розділ `BACKUP_*`): див. «Бекапи».
- **Job міграцій** — той самий `.env`, що й backend.

Токени, OAuth-застосунки та `IDENTITY_PEPPER`/`INTERNAL_API_KEY`/`CALENDAR_IMPORT_KEY` для беті й проду — окремі ([environments.md](environments.md)). `IDENTITY_PEPPER` після запуску не змінювати.

### Dev-вхід на беті

У `backend/.env` беті: `DEV_LOGIN_ENABLED=true`, `DEV_LOGIN_CODES=мітка:код,…`, `TRUST_PROXY>=1`. Фронтенд беті має сторінку `/login/dev` (збірка з гілки `beta`); вхід вимикається одним рядком `DEV_LOGIN_ENABLED=false` і перезапуском бекенду. На проді ці змінні задавати не можна — бекенд не стартує. Докладно: [environments.md](environments.md#dev-вхід-за-середовищами).

## Налаштування dev-кластера

У dev-кластері файлів `.env` немає. Змінні середовища бекенду й бота беруться з двох джерел; значення кластера завжди перемагає однойменне з GitHub.

| Джерело                              | Змінні                                                                                                                                                                                                                                                                                                                                           | Хто міняє              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| Кластер                              | `NODE_ENV`, `DEPLOY_ENV`, `PORT`, `DATABASE_URL`, `MYSQL_PASSWORD`, `REDIS_URL`, `TRUST_PROXY`, `PUBLIC_BASE_URL`, `DEV_LOGIN_ENABLED`, `DEV_LOGIN_CODES`, `IDENTITY_PEPPER`, `INTERNAL_API_KEY`, `CALENDAR_IMPORT_KEY`; боту ще `BACKEND_INTERNAL_URL`                                                                                          | адміністратор кластера |
| Середовище GitHub `Test-Environment` | решта: `TELEGRAM_*` (зокрема `TELEGRAM_CLIENT_ID` і `TELEGRAM_CLIENT_SECRET` входу по OpenID — обидва або жодного), `OWNER_TELEGRAM_ID`, `GOOGLE_*`, `DISCORD_*`, `PUBLIC_CONTACT_EMAIL`, `HEALTH_*`, `CLOUDFLARE_PROXIED`, `LOG_LEVEL`, `RATE_LIMIT_*` тощо — повний перелік у [`scripts/cluster-secret.mjs`](../../scripts/cluster-secret.mjs) | власник                |

Воркфлоу [`secrets.yml`](../../.github/workflows/secrets.yml) бере перелічені в ньому поіменно значення середовища, відкидає порожні, запечатує їх відкритим сертифікатом кластера (Sealed Secrets) і комітить `deploy/secrets/ttrpg-external.yaml` у гілку `deploy`. Розпечатати файл може тільки кластер; пароля кластера в GitHub немає. Бекенд і бот перезапускаються самі, щойно значення змінилося.

**Одноразово (власник):**

1. Settings → Environments → `Test-Environment` → Deployment branches and tags → «Selected branches» → лише `beta`. Без цього секрети може прочитати воркфлоу з будь-якої гілки.
2. Звірити з адміністратором кластера відбиток сертифіката (у коментарі `secrets.yml`) іншим каналом зв'язку.
3. Прибрати тестові значення; внести свої під тими самими назвами. Усе приватне, зокрема `PUBLIC_CONTACT_EMAIL`, — секретами: значення змінних GitHub у журналах не приховує.

**Змінити значення:** оновіть його в середовищі й запустіть воркфлоу: пуш у `beta` або Actions → останній запуск «Send the app's secrets…» → «Re-run all jobs» (бере поточні значення; запуск не старший за 30 днів). Кнопки «Run workflow» немає, доки файлу немає на `main`. Видалене значення зникає з кластера після наступного запуску. Доки в середовищі немає жодної відомої назви, запуск завершується помилкою — це не заважає розкатці.

**Нове налаштування в коді:** додайте назву до `scripts/cluster-secret.mjs` і до кроку в `secrets.yml` (тест `npm run test:scripts` цього вимагає).

**Якщо не дійшло** (Argo CD, `ttrpg-secrets`):

| Що видно                                   | Причина                                          |
| ------------------------------------------ | ------------------------------------------------ |
| Degraded, «no key could decrypt secret»    | печатка іншого кластера чи іншого Secret         |
| OutOfSync, «… is not permitted in project» | у `deploy/secrets/` є чужий файл                 |
| Synced і Healthy, а значення немає         | назву ставить кластер або воркфлоу не запускався |
| Нічого нового                              | воркфлоу не запускався: вкладка Actions          |

Правила: нічого іншого в `deploy/secrets/` не класти; назви Secret і простору не міняти (частина печатки); кроків, що друкують значення, не додавати. Запечатані файли лишаються в публічній історії назавжди, тож після підозри на витік міняйте самі токени. Прод — окреме середовище й окрема печатка, значень проду тут не тримати.

### Чим dev-кластер відрізняється від решти документа

- Проба бекенду — `/api/health/live` (і readiness теж); до Redis мережева політика пускає лише бекенд.
- Міграція — init-контейнер пода бекенду: якщо вона впала, працює старий под.
- Без tini, збирача логів і образу бекапів: **бекапів БД немає**, тож дані на беті — лише тестові.
- Файлова система лише для читання, писати можна тільки в `/tmp`. Назовні — лише TCP 443; до фронтенду бекенд не ходить, тому `HEALTH_FRONTEND_URL` — публічна адреса сайту.
- Разові команди — у терміналі пода бекенду, з `/app/backend`: `node --import tsx src/cli/<скрипт>.ts [--apply]` (compose- і npm-форми з deploy.md тут не діють).
- Reverse proxy немає: тунель Cloudflare веде `/api`, `/socket.io`, `/robots.txt`, `/sitemap.xml` на бекенд, решту — на фронтенд, `/api/internal` — 404.

## Мережа й проби

- **Бекенд (3000):** liveness — `GET /api/health/live` (200, поки процес живий); readiness — `GET /api/health` (MySQL, Redis, воркер; 200 або 503). Повний стан усіх сервісів (з токеном `HEALTH_TOKEN`) і WebSocket-канал змін — [health.md](health.md).
- **Вихідний трафік бекенду (health):** для перевірок сервісів бекенду потрібен вихідний HTTPS до `api.telegram.org`, `telegram.org`, `oauth.telegram.org` (ще й для самого входу по OpenID), Google (`accounts.google.com`, `googleapis.com`, `www.gstatic.com`), `discord.com`, CDN аватарок, сторінок статусу провайдерів, Cloudflare R2 (`<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`) і до **власного публічного домену** (перевірки DNS, TLS і Cloudflare). Якщо мережева політика чи відсутній hairpin NAT це блокують, відповідні сервіси лишаються `degraded`/`down`, а загальний статус — `degraded`. Без `HEALTH_TOKEN` усю функцію вимкнено.
- **Фронтенд (8080):** проба — `GET /` (200).
- **Ingress / reverse proxy:** один origin; `/api`, `/socket.io`, `/sitemap.xml`, `/robots.txt` → backend:3000; решта → frontend:8080.
- **WebSocket `/socket.io`:** потрібні заголовки upgrade (`Upgrade`, `Connection`) і довгі таймаути читання. Бекенд використовує Redis-адаптер Socket.IO (`@socket.io/redis-adapter`), тож кілька реплік працюють разом. Клієнт Socket.IO стартує з long-polling і потім переходить на WebSocket (транспорти не обмежені), тому **при кількох репліках backend потрібні sticky sessions** (за cookie) на `/socket.io`; Redis-адаптер лише розсилає події між репліками. З однією реплікою нічого додаткового не потрібно.
- **`/api/internal/*` закрийте назовні** (404/403 в ingress): бот ходить сюди лише всередині кластера.
- **`TRUST_PROXY`** у `backend/.env` — кількість проксі між клієнтом і бекендом (ingress = `1`; якщо перед ingress є ще CDN чи балансувальник — більше). Від нього залежать IP-ліміти; на беті `>= 1` обов'язково.
- **Access-логи** ingress для `/api/cal/` вимкніть або приховайте шлях: у ньому секретний токен ICS-фіду.
- **Redis** — лише в приватній мережі й **з паролем**: `REDIS_URL=redis://:пароль@host:6379` (або ACL-користувач). Доступ до Redis рівнозначний доступу до будь-якого акаунта. MySQL і Redis назовні не публікуються.
- [`Caddyfile.example`](Caddyfile.example) — приклад для окремого сервера з Docker; у кластері необов'язковий і не потрібний.

### Прев'ю посилань, sitemap, robots

Боти прев'ю (Telegram, Discord, Facebook, Twitter, Slack, LinkedIn, WhatsApp) не виконують JS: для сторінок ігор і профілів ingress має віддавати їм мінімальний HTML з OG-метаданими: `/games/<id>` → `/api/og/games/<id>`, `/users/<publicId>` → `/api/og/users/<publicId>`, сторінка спонсорів `/sponsors` → `/api/og/sponsors`, список спонсорів `/sponsors/list` → `/api/og/sponsors-list`. Пошукові боти (Googlebot, bingbot, DuckDuckBot, Applebot, Qwantbot, Ecosia) отримують готовий HTML від бекенду (`/api/seo/…`, див. нижче); решта відвідувачів — звичайний SPA. Готові правила для nginx (`map $http_user_agent`) — у [README, «SEO і прев'ю посилань»](../../README.md#seo-і-превю-посилань). `/sitemap.xml` і `/robots.txt` віддає бекенд (на беті — `Disallow: /`).

У dev-кластері ingress, що розрізняє User-Agent, немає (зараз прев'ю не працює). Те саме робиться правилами Cloudflare → Rules → Transform Rules → Rewrite URL; маршрут тунелю `/api` веде на бекенд, змін у кластері не треба (**наживо не перевірено**). Умова в усіх — User-Agent містить одного з ботів, перелічених вище:

| Шлях                                  | Переписати на                                        |
| ------------------------------------- | ---------------------------------------------------- |
| починається з `/games/` або `/users/` | динамічно `concat("/api/og", http.request.uri.path)` |
| `/sponsors`                           | `/api/og/sponsors`                                   |
| `/sponsors/list`                      | `/api/og/sponsors-list`                              |

**Пошукові боти** — окремі правила (вище за правила прев'ю), умова — User-Agent містить `Googlebot`, `bingbot`, `DuckDuckBot`, `Applebot`, `Qwantbot` або `Ecosia`:

| Шлях                    | Переписати на                                         |
| ----------------------- | ----------------------------------------------------- |
| `/` (рівно)             | `/api/seo/home`                                       |
| починається з `/games/` | динамічно `concat("/api/seo", http.request.uri.path)` |

Бекенд віддає готові сторінки гри (`/games/<id>`) і добірок (`/games/online`, `/games/newcomers`, `/games/oneshots`, `/games/city/<slug>`, `/games/system/<slug>`) з тим самим текстом, що бачать люди; інші адреси під `/games/` (`/games/new`, `/games/<id>/edit`) — 404, бо пошуковикам вони не потрібні. Перевірка: `curl -A Googlebot https://<сайт>/games/online` — у відповіді `<h1>` добірки й список ігор.

## Міграції

Окремий Job перед оновленням бекенду: образ `ttrpg-backend` **з тим самим дайджестом**, що й у бекенду, той самий `.env`, команда:

```
node --import tsx src/db/migrate.ts
```

(робоча тека — `backend/` в образі). Успіх — код `0` і рядок `migrations applied`. Повторний запуск безпечний (застосовані пропускаються). Порядок: Job завершився успішно, тоді розкатка backend, тоді bot. Якщо Job впав, backend не розкочується. Правила для нових міграцій — [migrations.md](migrations.md).

## Бекапи

Образ `ttrpg-backup` — довго працюючий сервіс (Deployment на 1 репліку), **не CronJob**: розклад усередині (бекап щодня 03:30 UTC, перевірка відновлення щонеділі 04:30 UTC). Налаштовується лише `.env`; докладно — [backups.md](backups.md).

- Змінні: `BACKUP_PASSPHRASE`, `BACKUP_DB_HOST` (сервіс MySQL; за замовчуванням `mysql`), `BACKUP_DB_PORT`, `BACKUP_DB_USER`/`BACKUP_DB_PASSWORD` (користувач `backup`, права — у backups.md), `R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`/`R2_BACKUP_SECRET_ACCESS_KEY` (Cloudflare R2, ключ «Object Read & Write» лише для бакета бекапів). `BACKUP_ENABLED=false` — сервіс простоює (бета).
- **Том:** змонтуйте PVC у `/backups` (локальні копії: 30 щоденних + 12 місячних). Без запису в `/backups` сервіс завершується з поясненням у логу.
- **Довільний UID:** образ працює з будь-яким non-root UID (за замовчуванням числовий `USER 999`). Том має бути записуваним: задайте `securityContext.fsGroup` (і за потреби `runAsUser`). Образ пише лише в `/backups` і `/tmp`, тож `readOnlyRootFilesystem: true` можливий, якщо `/tmp` — `emptyDir` (бажано `medium: Memory`: там тимчасовий файл із паролем MySQL).
- `terminationGracePeriodSeconds` — до 600 с: бекап, що вже йде, дочікується.
- Разовий бекап: `kubectl exec … -- /opt/backup/backup-entrypoint.sh backup`.

## Логи

Застосунки пишуть JSON у stdout; що саме логується й які секрети редагуються — [logging.md](logging.md). Архів логів у Cloudflare R2 (180 днів — правило життєвого циклу бакета) необов'язковий: без ключів застосунки працюють як раніше.

- **Ротація — на kubelet:** `containerLogMaxSize` / `containerLogMaxFiles` у конфігу kubelet. Налаштування `json-file` (10m × 5) з наших compose-файлів у кластері не діють.
- **Збирач — Vector як DaemonSet** (образ `timberio/vector`, тег — як у `docker-compose.prod.yml`), конфіг — [`ops/vector/vector-k8s.yaml`](../../ops/vector/vector-k8s.yaml) (змонтуйте як `/etc/vector/vector.yaml`). Джерело `kubernetes_logs`, Docker-сокет не потрібен; hostPath `/var/log` (лише читання) для логів подів. На вузлах із Docker-runtime `/var/log/pods` — симлінки в `/var/lib/docker/containers`: змонтуйте й цей каталог лише для читання (на containerd не потрібно).
- **RBAC:** ServiceAccount із ClusterRole на `get`, `list`, `watch` для `pods`, `namespaces`, `nodes`.
- **Дисковий буфер:** hostPath на кожному вузлі в `/var/lib/vector` (`data_dir`), **не PVC** (DaemonSet — по томові на вузол). Буфер архіву 512 МБ (поведінка при збоях — у logging.md).
- **Змінні** — ті самі ключі `.env`, що й для compose (через ваш sealing): `R2_ACCOUNT_ID`, `R2_LOGS_BUCKET`, `R2_LOGS_ACCESS_KEY_ID`, `R2_LOGS_SECRET_ACCESS_KEY`; необов'язково `R2_LOGS_PREFIX`, `DEPLOY_ENV` (`dev`/`prod`). Обов'язково `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`, інакше Vector не підставить змінні в конфіг. Без обов'язкових змінних Vector не стартує. Для `kubernetes_logs` потрібна ще `VECTOR_SELF_NODE_NAME` із downward API:

  ```yaml
  env:
    - name: VECTOR_SELF_NODE_NAME
      valueFrom:
        fieldRef:
          fieldPath: spec.nodeName
  ```

- **Селектор подів:** `LOG_K8S_LABEL_SELECTOR` (за замовчуванням `app.kubernetes.io/part-of=nri`) — підлаштуйте під ваші мітки. Поле `service` береться з мітки `app.kubernetes.io/name` або імені контейнера.

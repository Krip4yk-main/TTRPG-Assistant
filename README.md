# НРІ Асистент

Вебзастосунок для пошуку ігор у настільних рольових іграх (НРІ): майстри публікують набори, гравці знаходять ігри. Монорепозиторій із воркспейсами `shared`, `backend`, `frontend`, `bot`.

## Вимоги

- Node.js 26 (LTS)
- Docker (для локальних MySQL та Redis)

## Запуск

```bash
npm i
cp .env.template .env      # корінь: змінні для docker-compose
npm run dev:db             # MySQL 8.4 + Redis 8
```

Далі скопіюйте `.env.template` → `.env` у кожній частині (`backend`, `frontend`, `bot`), після чого:

```bash
npm run db:migrate -w backend
npm run dev -w backend
npm run dev -w frontend
npm run dev -w bot
```

Корисні команди: `npm run lint`, `npm run typecheck`, `npm test`.

Тести бекенду йдуть паралельно (`TEST_WORKERS`, за замовчуванням 4): кожен воркер створює й мігрує власну БД `nri_test_<N>`, тож тестовому користувачу MySQL потрібні права на `nri\_test\_%` (див. `docker/mysql-init.sql`). Якщо том MySQL створено раніше, виконайте один раз від root: ``GRANT ALL PRIVILEGES ON `nri\_test\_%`.* TO 'nri'@'%';``

Локально швидше на окремій MySQL у пам'яті: `docker compose --profile test up -d mysql-test` (порт 3307, без fsync і binlog, дані зникають із перезапуском), у `backend/.env` — `DATABASE_URL_TEST=mysql://nri:<password>@localhost:3307/nri_test` і `TEST_WORKERS=8`. Повний прогін — ~2 хв замість ~8.

**Час у тестах константний.** У всіх воркспейсах тести бачать один «зараз» — `TEST_NOW` = пн 23.11.2026 10:00 UTC (`shared/test/test-now.ts`, `bot/test/test-now.ts`, `backend/test/test-now.ts`, `frontend/src/testing/test-now.ts`; значення однакове). Глобальний setup-файл (vitest `setupFiles`; у фронтенді — `setupFiles` білдера `@angular/build:unit-test` в `angular.json`) підмінює лише `Date`: годинник стартує з `TEST_NOW` на початку кожного файлу й іде вперед у реальному темпі, таймери справжні; перед і після кожного тесту годинник відновлюється. У бекенді час MySQL іде за тим самим годинником: тестовий пул (`syncDbClock` у `backend/test/helpers.ts`) перед кожним запитом/транзакцією ставить `SET TIMESTAMP`, тож `NOW()`/`CURRENT_TIMESTAMP` збігаються з `Date.now()` (і з `vi.setSystemTime` тесту). Два відступи від проду: у межах однієї транзакції час БД застигає на її початку (кілька `CURRENT_TIMESTAMP`/`created_at` у транзакції однакові, тож упорядкування за ними може давати нічию там, де в проді її не було б); `SYSDATE()` на `SET TIMESTAMP` не зважає (у коді не вживається). Правила:

- Дати у фікстурах — відносно `TEST_NOW` або щонайменше на 1 год від нього (годинник за прогін файлу відходить від `TEST_NOW` на секунди–хвилини), або явно задані тестом (`vi.useFakeTimers({ toFake: ['Date'] })` + `vi.setSystemTime(...)`); ніколи відносно реальної дати.
- Якщо тест підмінює таймери (`toFake: ['setTimeout', …]`), додавайте й `'Date'`, інакше в цьому тесті `Date` стане реальним.
- `vi.useRealTimers()` посеред тесту перемикає решту цього тесту на реальний час (наступний тест знову отримає `TEST_NOW`) — у звичайних тестах замість нього відновлюйте підміну, що потрібна тесту.
- Реальний час — лише в окремих тестах годинника (`shared/test/clock.test.ts`, `bot/test/clock.test.ts`, `backend/test/clock/clock.test.ts`, `frontend/src/testing/clock.spec.ts`): вони вмикають `vi.useRealTimers()` і перевіряють, що код без явного `now` бере справжній `Date.now()`.

Нотатки для розробки:

- Після змін у `@nri/shared` перезберіть його (`npm run build -w shared`) і перезапустіть `ng serve`, видаливши `frontend/.angular/cache` (Vite попередньо збирає лінкований пакет).
- Навчання нового користувача: як додати чи змінити крок і правило для планів — [`docs/tour.md`](docs/tour.md).
- Часовий пояс акаунта визначає календар доступності, а не навпаки: сітка календаря показується в поясі акаунта, `PUT /api/me/availability` пояс не змінює (поле `timezone` у тілі ігнорується). Змінити пояс можна лише в налаштуваннях акаунта (`PATCH /api/me/timezone`); слоти при цьому не перераховуються — вт 19:00–23:00 лишається вт 19:00–23:00 у новому поясі.

## Розгортання

Деплой у кластер: пуш у `beta` (dev) або `main` (prod) запускає `.github/workflows/deploy.yml`, що збирає чотири образи (`backend`, `bot`, `frontend`, `backup`) і пише їх дайджести в гілку `deploy`. Опис для DevOps — [`docs/ops/cluster.md`](docs/ops/cluster.md); налаштування серверів лише в `.env`.

Логи: JSON у stdout із ротацією; необов'язковий збирач в архів Cloudflare R2 вмикається ключами в `.env` і `docker compose --profile logs up -d vector` — [`docs/ops/logging.md`](docs/ops/logging.md).

Telegram-канал нових ігор (необов'язково, вмикається ключами в `backend/.env`): [`docs/ops/telegram-channel.md`](docs/ops/telegram-channel.md).

Стан сервісів (внутрішніх і сторонніх): `GET /api/health/services` з токеном `HEALTH_TOKEN`, WebSocket `/health`, трекер `node scripts/health-watch.mjs` — [`docs/ops/health.md`](docs/ops/health.md).

### Збірка образів

Усі образи збираються з кореня репозиторію (базовий образ `node:26-alpine`, процеси працюють не від root; фронтенд — `nginxinc/nginx-unprivileged`):

```bash
docker build -f backend/Dockerfile -t nri-backend .
docker build -f bot/Dockerfile -t nri-bot .
docker build -f frontend/Dockerfile -t nri-frontend .
docker build -f scripts/ops/Dockerfile.backup -t ttrpg-backup .
```

Ім'я Telegram-бота й увімкнені способи входу фронтенд бере під час запуску з бекенду (`GET /api/public-config`, з його `.env`); у збірці лишаються лише `NG_APP_DEPLOY_ENV` і `NG_APP_DEV_LOGIN` (за замовчуванням `false`), образ — nginx зі статикою на порту 8080 (SPA: `try_files … /index.html`). Кнопки на `/login` (Telegram, Google, Discord) і ім'я бота залежать від відповіді бекенду `/api/public-config`: у локальній розробці бекенд має бути запущений, інакше форма входу покаже «сервіс недоступний». Бекенд слухає порт 3000. Запускайте контейнери з `docker run --init` (або `init: true` у compose), щоб сигнали та зомбі-процеси оброблялися коректно.

### Змінні середовища

- backend: [`backend/.env.template`](backend/.env.template) (передавайте через `--env-file` або секрети оркестратора);
- bot: [`bot/.env.template`](bot/.env.template);
- frontend: [`frontend/.env.template`](frontend/.env.template) (лише build args, не секрети).

Обов'язково для production:

- `NODE_ENV=production` — задайте явно (за замовчуванням `development`);
- `DEV_LOGIN_ENABLED` не задавати або `false`;
- `TRUST_PROXY` — кількість проксі перед бекендом (наприклад, `1`);
- `PUBLIC_BASE_URL` — публічний https-URL застосунку; `IDENTITY_PEPPER`, `INTERNAL_API_KEY` — унікальні випадкові значення (≥32 символи, `openssl rand -base64 32`), `INTERNAL_API_KEY` однаковий у backend і bot. Бот теж потребує `PUBLIC_BASE_URL` (посилання в Telegram-сповіщеннях): з `NODE_ENV=production` (так у `bot/Dockerfile`) без нього бот не стартує — локальна заглушка `http://localhost:4200` діє лише в dev/test.
- `IDENTITY_PEPPER` **ніколи не змінюйте** після запуску: ротація анулює всі надгробки ідентичностей, зокрема бани видалених акаунтів;
- Redis у production — лише в приватній мережі і **з автентифікацією** (`requirepass` або ACL-користувач, `REDIS_URL=redis://user:password@host:6379`): бекенд довіряє вмісту Redis (кеш сесій, надгробки відкликаних сесій, OAuth state), тож доступ до Redis рівнозначний доступу до будь-якого акаунта;
- вхід через Google / Discord — необов'язковий: задайте `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` чи `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET` (redirect URI — `${PUBLIC_BASE_URL}/api/auth/<google|discord>/callback`) — кнопки входу з'являться самі (їх вмикає `GET /api/public-config`); без змінних ендпоінти провайдера відповідають NOT_FOUND;
- MySQL і Redis не публікуйте назовні: локальний `docker-compose.yml` прив'язує їхні порти лише до `127.0.0.1`.
- імпорт календаря з iCal-посилання — `CALENDAR_IMPORT_KEY` (base64 рівно 32 байтів, `openssl rand -base64 32`): ним шифруються збережені посилання (AES-256-GCM). Без ключа імпорт вимкнено. Бекенд завантажує посилання користувачів сам (лише https, без приватних адрес, 10 с, 2 МБ), тож йому потрібен вихідний доступ до інтернету на порт 443; заміна ключа «ламає» всі підключені імпорти (користувачі зберігають посилання знову).

### Reverse proxy

Фронтенд і API мають бути на **одному origin** за reverse proxy:

- `/api` і `/socket.io` (із заголовками WebSocket upgrade: `Upgrade`, `Connection`) → backend:3000;
- усе інше → frontend:8080;
- `/api/internal/*` має **блокуватися** для публічного інтернету (повертати 404/403): бот звертається до бекенду напряму по внутрішній мережі.

Приклад для nginx (адреси `backend:3000` / `frontend:8080` — якщо nginx у тій самій мережі Docker; для проксі на хості — `127.0.0.1:3000` / `127.0.0.1:8080`). Варіант з автоматичним HTTPS на Caddy — [`docs/ops/Caddyfile.example`](docs/ops/Caddyfile.example).

```nginx
location /api/internal/ { return 404; }   # має стояти перед /api/

location /api/ {
  proxy_pass http://backend:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location /socket.io/ {
  proxy_pass http://backend:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location / {
  proxy_pass http://frontend:8080;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

#### SEO і прев'ю посилань

`/sitemap.xml` і `/robots.txt` віддає бекенд (без сесії; кеш 1 год) — проксіюйте їх на backend. Боти прев'ю посилань (Telegram, Discord, Facebook, Twitter, Slack, LinkedIn, WhatsApp) не виконують JS, тож для сторінок ігор і профілів їх варто перенаправляти на мінімальні HTML-документи з OG-метаданими (`/api/og/games/:id`, `/api/og/users/:publicId`, для сторінок спонсорів — `/api/og/sponsors` і `/api/og/sponsors-list` (список спонсорів `/sponsors/list`) з легкою прев'ю-картинкою `/assets/promo/nri-promo-og.jpg`, 1200×630). Пошукові боти (Googlebot, bingbot та інші) — окремим правилом на готові сторінки бекенду `/api/seo/…` (`/` → `/api/seo/home`, `/games/…` → `/api/seo/games/…`; див. `frontend/nginx.conf` і [cluster.md](docs/ops/cluster.md#превю-посилань-sitemap-robots)); у список ботів прев'ю їх не додавайте. Блоки нижче розмістіть **перед** `location /`; `map` — у контексті `http`:

```nginx
map $http_user_agent $is_preview_bot {
  default 0;
  ~*(TelegramBot|Discordbot|facebookexternalhit|Twitterbot|Slackbot|LinkedInBot|WhatsApp) 1;
}

location = /sitemap.xml {
  proxy_pass http://backend:3000;
  proxy_set_header Host $host;
}

location = /robots.txt {
  proxy_pass http://backend:3000;
  proxy_set_header Host $host;
}

location ~ ^/games/(\d+)$ {
  if ($is_preview_bot) { rewrite ^/games/(\d+)$ /api/og/games/$1 last; }
  proxy_pass http://frontend:8080;
  proxy_set_header Host $host;
}

location ~ ^/users/([a-z0-9]+)$ {
  if ($is_preview_bot) { rewrite ^/users/([a-z0-9]+)$ /api/og/users/$1 last; }
  proxy_pass http://frontend:8080;
  proxy_set_header Host $host;
}

location = /sponsors {
  if ($is_preview_bot) { rewrite ^ /api/og/sponsors last; }
  proxy_pass http://frontend:8080;
  proxy_set_header Host $host;
}

location = /sponsors/list {
  if ($is_preview_bot) { rewrite ^ /api/og/sponsors-list last; }
  proxy_pass http://frontend:8080;
  proxy_set_header Host $host;
}
```

Ігри з віковою позначкою 16+/18+/21+, чернетки та скасовані ігри, а також видалені профілі отримують нейтральні мета-теги з `noindex` і без опису.

`TRUST_PROXY` має дорівнювати кількості проксі-хопів перед бекендом: хибне значення ламає IP у rate-limit і secure-cookie.

### Міграції

Бекенд не виконує міграції при старті. Запускайте перед першим стартом і після кожного оновлення:

```bash
docker run --rm --env-file backend/.env nri-backend node --import tsx src/db/migrate.ts
# або з вихідного коду: npm run db:migrate -w backend
```

### Вхід через Telegram і Google

- Telegram Login: у BotFather виконайте `/setdomain` і вкажіть домен застосунку.
- Google OAuth: redirect URI — `${PUBLIC_BASE_URL}/api/auth/google/callback`.

### Власник

Власник спершу входить в застосунок і заповнює профіль, після чого на сервері:

```bash
npm run seed:owner -w backend -- --nickname <nick>
# або в контейнері:
docker run --rm --env-file backend/.env nri-backend node --import tsx src/cli/seed-owner.ts --nickname <nick>
```

### Відомі обмеження

- Шрифти підвантажуються з Google CDN.

## Ліцензія

Проєкт **не є open-source**: [PolyForm Noncommercial 1.0.0](LICENSE) — код можна переглядати й використовувати лише некомерційно; комерційне використання (зокрема запуск як сервісу чи конкурентного продукту) — лише за окремою письмовою ліцензією. Використання репозиторію для навчання моделей ШІ заборонене — див. [AI_POLICY.md](AI_POLICY.md).

## Автор

- GitHub: [Krip4yk-main](https://github.com/Krip4yk-main)
- Email: [krip4yk.main@gmail.com](mailto:krip4yk.main@gmail.com)
- Telegram: [@krip4yk](https://t.me/krip4yk)
- LinkedIn: [Viacheslav Mykhalchenko](https://www.linkedin.com/in/viacheslav-mykhalchenko-752042171/)

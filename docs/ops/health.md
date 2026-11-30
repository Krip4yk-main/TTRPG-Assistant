# Стан сервісів: health API і WebSocket (План 25)

Бекенд віддає структурований стан усіх внутрішніх і сторонніх сервісів — для моніторингу, ботів і термінального трекера. Є три HTTP-ендпоінти, WebSocket-канал змін і скрипт-трекер.

## Ендпоінти

| Ендпоінт                   | Для чого                                                                              | Авторизація    |
| -------------------------- | ------------------------------------------------------------------------------------- | -------------- |
| `GET /api/health/live`     | процес живий (docker healthcheck), без звернень до сервісів; завжди `200 {"ok":true}` | немає          |
| `GET /api/health`          | readiness: MySQL, Redis, воркер; `{ ok, db, redis, worker }`; 200 або 503, кеш 2 с    | немає          |
| `GET /api/health/services` | повний стан усіх сервісів (контракт нижче)                                            | `HEALTH_TOKEN` |

`/api/health/live` і `/api/health` не змінювались і не залежать від сторонніх сервісів: повільний чи завислий сторонній сервіс не сповільнює їх і не валить docker healthcheck.

### `GET /api/health/services`

Заголовок `Authorization: Bearer <HEALTH_TOKEN>`. Відповіді:

- **200** — завжди, коли токен правильний. Стан (навіть `down`) — у тілі, а не в HTTP-коді: монітор відрізняє «сервіс лежить» від «ендпоінт недоступний». Заголовок `Cache-Control: no-store`.
- **401** `{"error":{"code":"UNAUTHENTICATED"}}` — токена немає або він хибний (`WWW-Authenticate: Bearer`).
- **404** — `HEALTH_TOKEN` не задано в env бекенду: ендпоінт вимкнено, маршруту немає. У dev-кластері `HEALTH_TOKEN` і `HEALTH_FRONTEND_URL` (публічна адреса сайту) задаються в середовищі GitHub ([cluster.md](cluster.md#налаштування-dev-кластера)).
- **429** — забагато невдалих спроб з однієї адреси (ліміт нижче). У цьому вікні навіть правильний токен дістане 429.

Сторонні сервіси цей запит не опитує: віддається знімок фонового опитувача (поле `checkedAt` кожного сервісу). Внутрішні `mysql`, `redis`, `worker` перевіряються як у `/api/health` (кеш 2 с).

### Формат відповіді (`schemaVersion: 1`)

Схему описано zod-схемою `healthServicesResponseSchema` у `@nri/shared` (`shared/src/contracts/health.ts`). Приклад:

```json
{
  "schemaVersion": 1,
  "status": "degraded",
  "env": "prod",
  "version": "0.31.4-beta",
  "checkedAt": "2026-11-28T10:15:30.000Z",
  "services": [
    {
      "id": "mysql",
      "kind": "internal",
      "required": true,
      "status": "ok",
      "latencyMs": 3,
      "checkedAt": "2026-11-28T10:15:30.000Z",
      "message": null
    },
    {
      "id": "discord_api",
      "kind": "external",
      "required": false,
      "status": "down",
      "latencyMs": null,
      "checkedAt": "2026-11-28T10:15:12.000Z",
      "message": "timeout; provider reports major_outage",
      "provider": {
        "status": "major_outage",
        "url": "https://discordstatus.com",
        "checkedAt": "2026-11-28T10:12:00.000Z"
      }
    },
    {
      "id": "logs_axiom",
      "kind": "external",
      "required": false,
      "status": "not_configured",
      "latencyMs": null,
      "checkedAt": "2026-11-28T10:15:30.000Z",
      "message": null
    }
  ]
}
```

(У реальній відповіді — усі сервіси з реєстру, у порядку реєстру.)

- `status` (загальний) — `ok | degraded | down`; `env` — `local | dev | prod` (`DEPLOY_ENV`); `version` — версія збірки застосунку (не бібліотек), див. [version.md](version.md).
- `kind` — `internal` (наш процес чи інфраструктура) або `external` (стороннє).
- `required` — обов'язковий сервіс: `mysql`, `redis`, `worker`.
- `latencyMs`, `checkedAt` — `null`, якщо сервіс ще не перевірявся або перевірка не вимірює час.
- `message` — коротка причина англійською (до 200 символів), без секретів, адрес, токенів і версій бібліотек; `null`, якщо нема що сказати.
- `provider` — лише для сторонніх сервісів, де провайдер має публічну сторінку статусу.

### Статуси сервісу

| Статус           | Значення                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `ok`             | працює                                                                                                                 |
| `not_configured` | не підключено: немає ключів чи налаштувань (не збій; правила — у таблиці сервісів нижче)                               |
| `down`           | лежить: помилка, відмова, таймаут з'єднання, відхилений токен                                                          |
| `stale`          | зависло: процес є, але не просувається чи дані застарілі (воркер, бекап чи архів логів давно не робились)              |
| `degraded`       | працює з проблемами: відповідь повільніша за 1.5 с, обмеження частоти (429) з боку сервісу, частина функцій недоступна |
| `unknown`        | стан ще не перевірявся (одразу після старту) або перевірку неможливо виконати                                          |

Кожна перевірка має таймаут 3 с (таймаут — `down`).

### Загальний статус

- `down` — якщо будь-який `required` сервіс (`mysql`, `redis`, `worker`) не `ok`;
- `degraded` — якщо будь-який інший сервіс `down`, `stale` чи `degraded`;
- `ok` — інакше. `not_configured` і `unknown` загальний статус не погіршують.

### Статус провайдера (`provider`)

`{ "status", "url", "checkedAt" }`, де `status` — `operational | degraded | partial_outage | major_outage | maintenance | unknown`. Це офіційний статус самого провайдера, окремо від нашої перевірки: наш `ok` при `provider.status` `major_outage` означає, що ми ще нічого не помітили, а провайдер уже знає про інцидент. Статус провайдера не впливає на `status` сервісу й загальний статус. Оновлюється раз на 5 хв.

| Провайдер    | Сторінка                         | Джерело                                                           |
| ------------ | -------------------------------- | ----------------------------------------------------------------- |
| Discord      | https://discordstatus.com        | Statuspage `/api/v2/status.json`                                  |
| Cloudflare   | https://www.cloudflarestatus.com | Statuspage `/api/v2/status.json`                                  |
| Axiom        | https://status.axiom.co          | Statuspage `/api/v2/status.json`                                  |
| Google Cloud | https://status.cloud.google.com  | `incidents.json` (відкриті інциденти)                             |
| Backblaze    | https://status.backblaze.com     | лише посилання, статус завжди `unknown` (машиночитного API немає) |

Telegram офіційної сторінки статусу не має — поле `provider` у його записах відсутнє.

## Реєстр сервісів

Єдиний список у коді — `backend/src/health/registry.ts` (`SERVICES`); порядок — порядок у відповіді. Тест `backend/test/health/docs.test.ts` звіряє цю таблицю з реєстром: новий сервіс додається в реєстр **і** сюди (перша колонка — `id` в зворотних лапках).

Колонка «Коли `not_configured`» — явне правило «не підключено» для кожного сервісу.

| id                      | Тип        | Обов'язковий | Що перевіряється                                                                                                                             | Коли `not_configured`                                                                                                         | Провайдер                                      |
| ----------------------- | ---------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `mysql`                 | внутрішній | так          | запит до БД                                                                                                                                  | ніколи                                                                                                                        | —                                              |
| `redis`                 | внутрішній | так          | запит до Redis                                                                                                                               | ніколи                                                                                                                        | —                                              |
| `worker`                | внутрішній | так          | цикл задач просувався (`stale`, якщо давно ні)                                                                                               | ніколи                                                                                                                        | —                                              |
| `bot`                   | внутрішній | ні           | сигнал життя Telegram-бота через внутрішній API (`down`, якщо його немає понад 90 с чи ще не було)                                           | немає `TELEGRAM_BOT_TOKEN`                                                                                                    | —                                              |
| `backup`                | внутрішній | ні           | час останнього бекапу в бакеті (`nri/daily/`); `stale`, якщо понад 26 год або бекапів немає                                                  | немає хоч одного з `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`         | —                                              |
| `frontend`              | внутрішній | ні           | статика відповідає 2xx                                                                                                                       | немає `HEALTH_FRONTEND_URL`                                                                                                   | —                                              |
| `telegram_bot_api`      | сторонній  | ні           | `getMe` тим самим токеном, яким шле бот (токен відхилено — `down`)                                                                           | немає `TELEGRAM_BOT_TOKEN` чи `TELEGRAM_BOT_USERNAME`                                                                         | немає                                          |
| `telegram_login_widget` | сторонній  | ні           | скрипт `telegram.org/js/telegram-widget.js` віддається                                                                                       | немає `TELEGRAM_BOT_TOKEN` чи `TELEGRAM_BOT_USERNAME`                                                                         | немає                                          |
| `google_oauth`          | сторонній  | ні           | OIDC discovery `accounts.google.com` і доступність ендпоінта токенів                                                                         | немає `GOOGLE_CLIENT_ID` чи `GOOGLE_CLIENT_SECRET`                                                                            | Google Cloud                                   |
| `discord_api`           | сторонній  | ні           | `GET discord.com/api/v10/gateway` (без авторизації, без витрати лімітів)                                                                     | немає `DISCORD_CLIENT_ID` чи `DISCORD_CLIENT_SECRET`                                                                          | Discord                                        |
| `avatar_cdns`           | сторонній  | ні           | HEAD CDN аватарів підключених провайдерів входу (`cdn.discordapp.com`, `lh3.googleusercontent.com`, `t.me`); недоступна частина — `degraded` | жоден провайдер входу (Telegram, Google, Discord) не підключено                                                               | —                                              |
| `backup_storage`        | сторонній  | ні           | доступ до бакета бекапів (перелік файлів)                                                                                                    | як у `backup`                                                                                                                 | Cloudflare (R2) чи Backblaze (B2) — за адресою |
| `logs_axiom`            | сторонній  | ні           | лише досяжність Axiom (токен бекенду не потрібен)                                                                                            | немає `AXIOM_DATASET`                                                                                                         | Axiom                                          |
| `logs_archive`          | сторонній  | ні           | найновіший файл архіву логів за останні дні; `stale`, якщо понад 26 год або файлів немає                                                     | немає хоч одного з `LOG_ARCHIVE_ENDPOINT`, `LOG_ARCHIVE_BUCKET`, `LOG_ARCHIVE_ACCESS_KEY_ID`, `LOG_ARCHIVE_SECRET_ACCESS_KEY` | Cloudflare (R2) чи Backblaze (B2) — за адресою |
| `tls_certificate`       | сторонній  | ні           | сертифікат домену `PUBLIC_BASE_URL`: днів до завершення; `degraded` менш ніж за 14 днів, `down` — прострочений чи недійсний                  | `PUBLIC_BASE_URL` не `https://`                                                                                               | —                                              |
| `dns_public`            | сторонній  | ні           | домен резолвиться й `/api/health/live` відповідає ззовні по HTTPS                                                                            | `PUBLIC_BASE_URL` не `https://`                                                                                               | —                                              |
| `cloudflare`            | сторонній  | ні           | `/cdn-cgi/trace` на нашому домені (домен справді за Cloudflare)                                                                              | `PUBLIC_BASE_URL` не `https://` або `CLOUDFLARE_PROXIED` не `true`                                                            | Cloudflare                                     |
| `internet_outbound`     | сторонній  | ні           | вихідний HTTPS (потрібен для перевірки картинок і імпорту календарів)                                                                        | ніколи                                                                                                                        | —                                              |

## WebSocket: простір імен `/health`

Socket.IO-простір імен `/health` на наявному сервері (той самий шлях `/socket.io`, Redis-адаптер — працює з кількома інстансами бекенду). Без `HEALTH_TOKEN` в env простір імен не існує: клієнт дістане помилку `Invalid namespace`.

### Підключення

Токен — **одним** зі способів:

- `auth: { token: "<HEALTH_TOKEN>" }` у handshake (клієнти Socket.IO);
- заголовок `Authorization: Bearer <HEALTH_TOKEN>` (Postman, Node-боти; для транспорту websocket поза браузером — браузер не дозволяє власні заголовки).

Сесійні cookie не розглядаються взагалі. Помилки handshake (`connect_error`, `err.message`):

| Повідомлення        | Причина                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `UNAUTHENTICATED`   | токена немає або він хибний                                                    |
| `RATE_LIMITED`      | забагато невдалих спроб з цієї адреси                                          |
| `TOO_MANY_CLIENTS`  | на цьому інстансі вже 20 підписників                                           |
| `Invalid namespace` | `HEALTH_TOKEN` не задано на сервері (або хибний шлях: потрібен саме `/health`) |

### Події (сервер → клієнт)

**`health.snapshot`** — одразу після підключення: повний стан, той самий формат, що відповідь `GET /api/health/services` (див. приклад вище).

**`health.changed`** — лише коли стан відрізняється від попереднього; без змін — тиша. Містить лише сервіси, що змінилися, і загальний статус:

```json
{
  "schemaVersion": 1,
  "status": "degraded",
  "previousStatus": "ok",
  "checkedAt": "2026-11-28T10:16:30.000Z",
  "changes": [
    {
      "id": "discord_api",
      "kind": "external",
      "from": "ok",
      "to": "down",
      "message": "timeout"
    }
  ]
}
```

- `previousStatus` — `null`, якщо попереднього загального статусу ще не було (перший запуск).
- **`startup: true`** (на рівні події й у кожній зміні) — це перший відомий стан після запуску (`unknown` → фактичний), а не справжня зміна. Бот чи монітор не повинен сповіщати про нього як про збій чи відновлення. Перезапуск бекенду не породжує хибних «змін»: попередній стан зберігається в Redis (`nri:health:previous`), порівняння атомарне, тож кілька інстансів не дублюють події.

Схеми: `healthChangedEventSchema` у `@nri/shared`; імена подій — константи `HEALTH_SNAPSHOT_EVENT`, `HEALTH_CHANGED_EVENT`.

### Коли виконуються перевірки

- **Опитувач** у воркері — раз на 60 с; кожна перевірка з таймаутом 3 с, повільніше за 1.5 с — `degraded`. Сторінки статусу провайдерів — раз на 5 хв. Результати зберігаються в Redis. Жоден сторонній сервіс не опитується частіше разу на хвилину.
- **Тригери** — позачергова перевірка одного сервісу: збій внутрішньої перевірки під час звичайного `GET /api/health`, відмова Telegram API під час надсилання, помилка OAuth (Google, Discord), зникнення сигналу життя бота. Для одного сервісу тригер спрацьовує не частіше разу на 10 с (між інстансами — через Redis); решта в цьому вікні придушуються.
- **Внутрішні ендпоінти** (ключ `INTERNAL_API_KEY`, назовні закриті, для зовнішнього використання не призначені): `POST /api/internal/health/trigger` з тілом `{ "service": "<id>" }` — позачергова перевірка сервісу для інструментів поза бекендом (відповідь 202; придушення 10 с); `POST /api/internal/bot/heartbeat` — сигнал життя, який бот шле кожні 30 с.

### Ліміти

- Підписників `/health` — не більше **20** на інстанс (`TOO_MANY_CLIENTS`).
- Невдалі спроби авторизації (HTTP 401 і відмови handshake) — не більше **30 за 15 хв** з однієї адреси; далі — 429 (HTTP) чи `RATE_LIMITED` (WebSocket). Успішні запити не рахуються: монітор із правильним токеном ліміт не вичерпує. Лічильники — в Redis; якщо Redis недоступний, ліміт пропускається (токен перевіряється завжди), авторизований запит усе одно дістає 200.
- Ping/pong і закриття неактивних — стандартні для Socket.IO.

## Приклади

### curl

```bash
curl -s -H "Authorization: Bearer $HEALTH_TOKEN" https://example.com/api/health/services \
  | jq '.status, (.services[] | select(.status != "ok" and .status != "not_configured"))'
```

Токен беріть зі змінної середовища чи менеджера секретів; не вставляйте його в скрипти в репозиторії.

### Моніторинг доступності (uptime monitor)

Більшість сервісів (UptimeRobot, Better Stack, Uptime Kuma) вміють HTTP-перевірку із заголовком і пошуком ключового слова чи JSON-запитом:

- URL `https://example.com/api/health/services`, заголовок `Authorization: Bearer <HEALTH_TOKEN>`, очікуваний код 200;
- загальний статус: JSON-запит `$.status` (Uptime Kuma — тип «HTTP(s) — Json Query», вираз `status`, очікуване значення `ok`). Пошук ключового слова `"status":"ok"` ненадійний: збігається з будь-яким сервісом;
- окремий сервіс: `$.services[?(@.id=='discord_api')].status`.

Простіший варіант без токена — `GET /api/health` (200 або 503 за обов'язковими сервісами), але без сторонніх сервісів.

### Мінімальний бот на Node (socket.io-client)

```js
import { io } from 'socket.io-client';

const socket = io(`${process.env.HEALTH_URL}/health`, {
  transports: ['websocket'],
  auth: { token: process.env.HEALTH_TOKEN },
});

socket.on('health.snapshot', (snap) => {
  console.log(`status=${snap.status}, services=${snap.services.length}`);
});

socket.on('health.changed', (event) => {
  // Перший стан після запуску — не збій і не відновлення.
  for (const c of event.changes.filter((x) => !x.startup)) {
    console.log(`${c.id}: ${c.from} -> ${c.to}${c.message ? ` (${c.message})` : ''}`);
  }
});

socket.on('connect_error', (err) => {
  // UNAUTHENTICATED, RATE_LIMITED, TOO_MANY_CLIENTS або Invalid namespace
  console.error('health connect failed:', err.message);
});
```

## Postman: підключення до `/health`

Postman підтримує Socket.IO-запити.

1. **New → Socket.IO** (новий запит типу Socket.IO).
2. В адресі вкажіть базу середовища й простір імен: `{base}/health`, наприклад `http://localhost:3000/health` або `https://example.com/health`. Простір імен — це шлях `/health`; шлях транспорту `/socket.io` Postman додає сам.
3. **Settings** запиту → версія клієнта **v4** (сервер на Socket.IO 4).
4. Токен — одним зі способів:
   - вкладка **Headers** → `Authorization: Bearer <HEALTH_TOKEN>`;
   - або вкладка **Handshake** (Auth) → `{ "token": "<HEALTH_TOKEN>" }`.
5. Вкладка **Events** → додайте слухачів `health.snapshot` і `health.changed` (увімкніть «Listen»).
6. Натисніть **Connect**. Одразу прийде `health.snapshot`; далі в панелі повідомлень з'являтимуться `health.changed`, коли щось зміниться.

Типові помилки в панелі подій Postman:

- `UNAUTHENTICATED` — токен не передано чи він хибний (це має бути значення `HEALTH_TOKEN` із `backend/.env` саме цього середовища);
- `Invalid namespace` — на сервері не задано `HEALTH_TOKEN` або в адресі не `/health`;
- `RATE_LIMITED` — забагато невдалих спроб, зачекайте до 15 хв;
- `TOO_MANY_CLIENTS` — вже 20 підписників.

Для одноразового запиту без Socket.IO використайте звичайний HTTP-запит `GET {base}/api/health/services` із заголовком `Authorization`.

## Трекер у терміналі: `scripts/health-watch.mjs`

Показує стан сервісів і лише його зміни, без потоку логів. Запускається простим `node`, на будь-якому сервері.

```bash
HEALTH_URL=http://localhost:3000 HEALTH_TOKEN=<HEALTH_TOKEN> node scripts/health-watch.mjs
HEALTH_TOKEN=<HEALTH_TOKEN> node scripts/health-watch.mjs --env beta
node scripts/health-watch.mjs --poll      # лише опитування, без WebSocket
```

- `HEALTH_URL` — база API середовища (без `/api`); `HEALTH_TOKEN` — той самий токен, що в env бекенду. Токен ніколи не друкується.
- `--env <назва>` бере адресу з `scripts/health-watch.envs.json` (ваша локальна копія, **у git не потрапляє**), а якщо її немає — працює лише `--env local` (з `scripts/health-watch.envs.example.json`). Для інших назв файл `health-watch.envs.json` обов'язковий: скопіюйте з прикладу й впишіть справжні адреси (у прикладі — заглушки `*.invalid`, їх трекер відхиляє, щоб токен ніколи не потрапив на чужий хост). Формат: `{ "beta": "https://…" }` — лише адреси, без токенів. Кілька середовищ — кілька запусків.
- **Режими:** WebSocket `/health`, якщо знайдено `socket.io-client` (необов'язкова залежність, шукається з поточної теки); інакше — опитування `GET /api/health/services` раз на 30 с. Обидва режими показують однаково.
- **Вивід:** на старті таблиця всіх сервісів (id, тип, статус, статус провайдера, час відповіді, причина) із загальним статусом; далі лише рядки змін (`HH:MM:SS  discord_api  ok → down  (timeout; provider: major_outage)`) і зміни загального статусу. Раз на годину тиші — рядок «стан без змін». Втрата й відновлення з'єднання — по одному рядку. Кольори (`ok` зелений, `degraded`/`stale` жовтий, `down` червоний, `not_configured`/`unknown` сірий) лише в терміналі.
- **Коди виходу:** `0` — Ctrl+C; `1` — немає `HEALTH_URL`/`HEALTH_TOKEN`, `--env` без назви, відсутній `health-watch.envs.json` для середовища чи заглушка `.invalid`, невідоме середовище, токен відхилено (401), ендпоінт вимкнено (404: на сервері немає `HEALTH_TOKEN`).

## Нотатки з експлуатації

- **`HEALTH_TOKEN`** — довгий випадковий рядок (мінімум 32 символи): `openssl rand -hex 32`. Лише в `backend/.env` сервера й у менеджері секретів моніторингу; ніколи не комітиться. Різні токени для беті й проду.
- **`TRUST_PROXY`.** Ліміти невдалих спроб рахуються за IP клієнта. За reverse proxy задайте `TRUST_PROXY` рівно за кількістю проксі між клієнтом і бекендом (див. [cluster.md](cluster.md#мережа-й-проби)); інакше всі клієнти матимуть одну адресу (проксі), і кілька хибних спроб заблокують навіть правильний моніторинг.
- **Ключі лише на читання.** Бекенд лише перелічує файли (час останнього бекапу й вивантаження логів). Для `BACKUP_S3_*` і `LOG_ARCHIVE_*` у `backend/.env` видайте окремі ключі з правом лише читання на бакет; ключі запису лишаються в контейнері backup і збирачі Vector.
- **Деплой бота й бекенду разом.** Сигнал життя бота надходить через внутрішній API: доки новий бот не надішле перший сигнал, `bot` показує `down`.
- **`bot` локально.** Якщо в бекенда є `TELEGRAM_BOT_TOKEN`, а процес бота не запущено, `bot` буде `down`, а загальний статус — `degraded`. Без токена `bot` — `not_configured`.
- **Google Cloud** — статус провайдера охоплює увесь GCP (не лише OAuth): лише інформація.
- **Axiom** — перевіряється лише досяжність; доставку логів (її робить Vector) не перевіряє.
- **`logs_archive`:** поріг `stale` 26 год витримує тихі періоди без логів.
- **Тригери без авторизації.** Помилки OAuth можуть викликати позачергові перевірки без авторизації користувача; частоту обмежує придушення 10 с на сервіс.
- **Бекап** з'являється в стані при найближчому опитуванні (до 60 с): `backup.sh` тригер не викликає.

Пов'язано: [cluster.md](cluster.md), [deploy.md](deploy.md), [environments.md](environments.md), [logging.md](logging.md), [backups.md](backups.md).

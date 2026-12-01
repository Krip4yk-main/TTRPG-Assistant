# Збір логів (План 23)

Застосунки пишуть JSON-логи (pino) у stdout. Далі:

- **Ротація:** усі сервіси в `docker-compose*.yml` мають `json-file` з `max-size: 10m`, `max-file: 5` (до 50 МБ на сервіс).
- **Збирач (необов'язковий):** [Vector](https://vector.dev) під compose-профілем `logs` читає логи контейнерів із міткою `nri.logs=true`, розбирає JSON-рядки (не-JSON лишає як `message`), додає `service` і `env` (`DEPLOY_ENV`), якщо їх нема, і відправляє:
  1. в **Axiom** (безкоштовний план, пошук ~30 днів);
  2. в **архів R2/B2** (S3-API): `<LOG_ARCHIVE_PREFIX>/date=РРРР-ММ-ДД/*.log.gz`, файли формуються щогодини (або по 64 МБ), зберігаються 180 днів (так обіцяє політика приватності): у compose їх чистить сервіс `logs-prune`, у кластері — правило життєвого циклу бакета (R2: Settings → Object lifecycle rules → Delete after 180 days; B2: Lifecycle Settings). Ключу `logs-prune` потрібне право видаляти; на B2 видалене лишається прихованою версією, тож там додайте «Keep only the last version».
     Обидва приймачі мають дисковий буфер (512 МБ, том `vector_data`), тож коротка недоступність не втрачає логи.

## Що логується і чого ніколи

Бекенд і бот пишуть по одному JSON-рядку на подію (pino) у stdout. Спільні поля: `time`, `level`, `service` (`backend`/`bot`), `env` (`DEPLOY_ENV`), `version`, `msg`. Кожен HTTP-запит бекенду після відповіді дає рядок `http request` з `reqId`, `method`, `route` (шаблон маршруту: числові id — `:id`, токени — `:token`, без query), `status`, `durationMs` і `userId` (для залогінених). 5xx — рівень `error`, решта — `info`; опитування `/api/health*` — `debug`. Також логуються запуск і зупинка, воркер задач, диспетчер подій, помилки бота й інтеграцій.

**Ніколи не потрапляє в лог** (редагування в `shared/src/log-redact.ts`, діє на будь-якій глибині об'єкта й у готовому рядку):

- за іменем ключа — `[REDACTED]`: cookie, authorization, CSRF, внутрішній ключ API, паролі й passphrase, будь-які `token`/`secret`/`pepper`/`api key`/`access key`/`private key`, ключі власника й імпорту, коди dev-входу, email, PKCE (`codeVerifier`), OAuth `nonce`/`state`, `hash` віджета Telegram і хеші секретів, підписи (`signature`, `sig`, `*-signature`);
- за змістом тексту: облікові дані в URL (`//user:pass@`), токени Telegram-ботів, токен ICS-фіду в шляху `/api/cal/…`, email (`[email]`), а також точні значення секретів із env бекенду;
- у помилках БД — без значень параметрів і SQL зі значеннями; те саме для `jobs.last_error` і `events.dispatch_error`.

IP-адреси не логуються: бекенд не пише IP клієнта в HTTP-лог (лише `reqId`, метод, шаблон маршруту, статус, тривалість, `userId`), а статичний фронтенд (nginx) не веде access-логу (`access_log off`), тож IP і user agent не потрапляють ні в Axiom, ні в архів.

Це страховка, а не дозвіл: не логуйте тіла запитів і сирі дані користувачів навмисно. Правило eslint `no-console` у `backend/src` і `bot/src` змушує використовувати логер.

## Рівень логування

`LOG_LEVEL` (`fatal|error|warn|info|debug|trace|silent`) у `.env` сервісу. Без нього: `info` у production, `debug` локально (з `pino-pretty`), `silent` у тестах. Некоректне значення бекенд відхиляє при завантаженні env.

## Як знайти всі рядки одного запиту

Кожна відповідь бекенду має заголовок `X-Request-Id`. Клієнт (чи ingress) може передати свій (8–128 символів `A-Za-z0-9._:-`), інакше генерується UUID. Скопіюйте його зі скарги користувача чи з вкладки Network і шукайте по полю `reqId` (див. запити нижче). Для локальних логів: `docker compose logs backend | grep <reqId>`.

## Де дивитися

**Локально / на сервері з compose:**

```bash
docker compose -f docker-compose.prod.yml logs --tail 200 -f backend bot
docker compose -f docker-compose.prod.yml logs backend | grep '"level":"error"'
```

У dev-режимі вивід `pino-pretty`, не JSON. Диск не заповниться: ротація 10 МБ × 5 файлів на сервіс.

**Axiom** (пошук, ~30 днів). Датасет — значення `AXIOM_DATASET`; вкладка Query/Stream, мова APL:

```
['<dataset>'] | where _time > ago(1h) and level == "error" | order by _time desc
['<dataset>'] | where reqId == "<X-Request-Id>" | order by _time asc
['<dataset>'] | where userId == 42 | where _time > ago(24h) | order by _time desc
['<dataset>'] | where service == "bot" and level in ("warn", "error") | take 100
['<dataset>'] | where route == "/api/games/:id" and status >= 500 | summarize count() by bin(_time, 5m)
```

Поля першого рівня: `level`, `service`, `env`, `msg`/`message`, `reqId`, `userId`, `route`, `status`, `durationMs`, `err`.

**Архів** (R2/B2, 180 днів). Структура: `<LOG_ARCHIVE_PREFIX>/date=РРРР-ММ-ДД/<час>-<uuid>.log.gz`, NDJSON (по рядку на подію), файли — щогодини або по 64 МБ. Скачати й прошукати добу (будь-який S3-клієнт, напр. `aws` CLI з endpoint бакета):

```bash
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # ключі архіву з .env
aws s3 sync "s3://$LOG_ARCHIVE_BUCKET/logs/date=2026-11-28/" ./logs-day --endpoint-url "$LOG_ARCHIVE_ENDPOINT"
zcat ./logs-day/*.log.gz | grep '<reqId>'
zcat ./logs-day/*.log.gz | jq -c 'select(.level=="error")'
```

Файли дня з'являються із затримкою до години (поточна пачка ще в буфері Vector).

## Підключення

1. Створіть датасет і API-токен Axiom лише з правом Ingest; бакет R2/B2 і ключ запису (бакет можна той самий, що для бекапів: префікс `logs/` не перетинається з `nri/`).
2. Додайте змінні в `.env` (див. «Увімкнення»). Для застосунків ключі необов'язкові: без них вони пишуть у stdout, як і раніше.
3. `docker compose -f docker-compose.prod.yml --profile logs up -d vector logs-prune`; перевірка — `docker compose ... logs vector` і свіжий рядок в Axiom за хвилину.

## Ліміти безкоштовного плану Axiom

За наявною інформацією (перевірте актуальні умови на axiom.co/pricing, перш ніж покладатися): до 500 ГБ інжесту на місяць і зберігання ~30 днів. Наш обсяг (один рядок на запит) на порядки менший; довша історія — в архіві.

## Поведінка при збоях

- **Немає/порожні ключі** (профіль `logs` увімкнено): Vector не стартує й пише `<ім'я> required`. Без профілю збирача ключі не потрібні.
- **Axiom недоступний:** дисковий буфер 512 МБ, після заповнення нові події для Axiom відкидаються (`drop_newest`) — архів не гальмується.
- **R2/B2 недоступний:** буфер архіву 512 МБ (`block`); після заповнення збирач чекає, а з ним затримується й Axiom. Логи контейнерів на хості лишаються (ротація). Лікування — відновити доступ.
- Перезапуск Vector безпечний: буфер у томі `vector_data`.
- Ризик інтерполяції змінних — див. примітку в «Увімкнення».

## Увімкнення

1. У кореневому `.env` задайте **усі** змінні (шаблони — `.env*.template`): `AXIOM_TOKEN` (API-токен лише з правом Ingest на датасет), `AXIOM_DATASET`, `LOG_ARCHIVE_BUCKET`, `LOG_ARCHIVE_ENDPOINT`, `LOG_ARCHIVE_ACCESS_KEY_ID`, `LOG_ARCHIVE_SECRET_ACCESS_KEY`; необов'язково `AXIOM_URL`, `LOG_ARCHIVE_REGION` (R2 — `auto`; B2 — реальний регіон бакета, напр. `us-west-004`, не `auto`), `LOG_ARCHIVE_PREFIX` (за замовчуванням `logs`, щоб не змішуватись із `nri/` бекапів; бакет можна той самий).
2. `docker compose -f docker-compose.prod.yml --profile logs up -d vector logs-prune`.

Без `--profile logs` збирач не запускається, і ключі не потрібні. Незадані або порожні обов'язкові змінні зупиняють Vector при завантаженні конфігу з повідомленням `<ім'я> required`.

Буфери: Axiom — `when_full: drop_newest` (пошук другорядний, збій Axiom не має гальмувати архів); архів — `block` (нічого не втрачаємо, але тривала недоступність R2/B2 після заповнення буфера 512 МБ гальмує збирач, а з ним і Axiom, бо перетворення спільне).

> Vector за замовчуванням не підставляє змінні в конфіг, тому в compose задано `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`. Збирач монтує `/var/run/docker.sock` (лише читання, але це доступ до Docker на хості) — образ закріплено тегом, конфіг у `ops/vector/vector.yaml`.
>
> Ризик підстановки: цей прапорець розкриває в конфігу будь-яку змінну з оточення контейнера; значення беруться лише з `.env` власника. Альтернатива — secret backends Vector (`SECRET[...]`).

## Kubernetes

Логи подів і так лежать на вузлах (kubelet), тож у кластері збирач — DaemonSet із `ops/vector/vector-k8s.yaml` (джерело `kubernetes_logs`, ті самі перетворення й приймачі). Маніфестів немає: розгортає Кейн; змінні — ті самі + `LOG_K8S_LABEL_SELECTOR` (за замовчуванням `app.kubernetes.io/part-of=nri` — підлаштуйте під мітки), `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`, `VECTOR_SELF_NODE_NAME` (downward API: `valueFrom.fieldRef.fieldPath: spec.nodeName`; без неї `kubernetes_logs` не знає свого вузла), hostPath `/var/log` і hostPath `/var/lib/vector`.

## Перевірка конфігу

```bash
docker run --rm -v "$PWD/ops/vector:/etc/vector:ro" -e VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true \
  -e AXIOM_TOKEN=x -e AXIOM_DATASET=x -e LOG_ARCHIVE_BUCKET=x -e LOG_ARCHIVE_ENDPOINT=https://x.invalid \
  -e LOG_ARCHIVE_ACCESS_KEY_ID=x -e LOG_ARCHIVE_SECRET_ACCESS_KEY=x \
  timberio/vector:0.62.0-alpine validate --no-environment /etc/vector/vector.yaml
```

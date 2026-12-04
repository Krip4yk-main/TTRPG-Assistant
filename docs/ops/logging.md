# Збір логів (План 23)

Застосунки пишуть JSON-логи (pino) у stdout. Далі:

- **Ротація:** усі сервіси в `docker-compose*.yml` мають `json-file` з `max-size: 10m`, `max-file: 5` (до 50 МБ на сервіс).
- **Збирач (необов'язковий):** [Vector](https://vector.dev) під compose-профілем `logs` читає логи контейнерів із міткою `nri.logs=true`, розбирає JSON-рядки (не-JSON лишає як `message`), додає `service` і `env` (`DEPLOY_ENV`), якщо їх нема, і відправляє їх в **архів у Cloudflare R2** (безкоштовний план, той самий акаунт, що й для [бекапів](backups.md), але окремий бакет): `<R2_LOGS_PREFIX>/date=РРРР-ММ-ДД/*.log.gz`. Файли формуються щогодини (або по 64 МБ) і зберігаються 180 днів (так обіцяє політика конфіденційності). Видаляє їх правило життєвого циклу бакета (див. «Підключення»), а в compose ще й сервіс `logs-prune` раз на добу — запобіжник, якщо правило забули.
  Приймач має дисковий буфер (512 МБ, том `vector_data`), тож коротка недоступність R2 не втрачає логи.
- **Окремого сервісу пошуку немає** (Axiom прибрано, щоб усе було в Cloudflare і в межах безкоштовного плану): свіжі логи дивимося на сервері (`docker compose logs`, `kubectl logs`), старіші — скачуємо потрібну добу з архіву й шукаємо `grep`/`jq` (див. «Де дивитися»).

## Що логується і чого ніколи

Бекенд і бот пишуть по одному JSON-рядку на подію (pino) у stdout. Спільні поля: `time`, `level`, `service` (`backend`/`bot`), `env` (`DEPLOY_ENV`), `version`, `msg`. Кожен HTTP-запит бекенду після відповіді дає рядок `http request` з `reqId`, `method`, `route` (шаблон маршруту: числові id — `:id`, токени — `:token`, без query), `status`, `durationMs` і `userId` (для залогінених). 5xx — рівень `error`, решта — `info`; опитування `/api/health*` — `debug`. Також логуються запуск і зупинка, воркер задач, диспетчер подій, помилки бота й інтеграцій.

**Ніколи не потрапляє в лог** (редагування в `shared/src/log-redact.ts`, діє на будь-якій глибині об'єкта й у готовому рядку):

- за іменем ключа — `[REDACTED]`: cookie, authorization, CSRF, внутрішній ключ API, паролі й passphrase, будь-які `token`/`secret`/`pepper`/`api key`/`access key`/`private key`, ключі власника й імпорту, коди dev-входу, email, PKCE (`codeVerifier`), OAuth `nonce`/`state`, `hash` віджета Telegram і хеші секретів, підписи (`signature`, `sig`, `*-signature`);
- за змістом тексту: облікові дані в URL (`//user:pass@`), токени Telegram-ботів, токен ICS-фіду в шляху `/api/cal/…`, email (`[email]`), а також точні значення секретів із env бекенду;
- у помилках БД — без значень параметрів і SQL зі значеннями; те саме для `jobs.last_error` і `events.dispatch_error`.

IP-адреси не логуються: бекенд не пише IP клієнта в HTTP-лог (лише `reqId`, метод, шаблон маршруту, статус, тривалість, `userId`), а статичний фронтенд (nginx) не веде access-логу (`access_log off`), тож IP і user agent не потрапляють в архів.

Це страховка, а не дозвіл: не логуйте тіла запитів і сирі дані користувачів навмисно. Правило eslint `no-console` у `backend/src` і `bot/src` змушує використовувати логер.

## Рівень логування

`LOG_LEVEL` (`fatal|error|warn|info|debug|trace|silent`) у `.env` сервісу. Без нього: `info` у production, `debug` локально (з `pino-pretty`), `silent` у тестах. Некоректне значення бекенд відхиляє при завантаженні env.

## Як знайти всі рядки одного запиту

Кожна відповідь бекенду має заголовок `X-Request-Id`. Клієнт (чи ingress) може передати свій (8–128 символів `A-Za-z0-9._:-`), інакше генерується UUID. Скопіюйте його зі скарги користувача чи з вкладки Network і шукайте по полю `reqId` (див. «Де дивитися»). Для локальних логів: `docker compose logs backend | grep <reqId>`.

## Де дивитися

**Локально / на сервері з compose:**

```bash
docker compose -f docker-compose.prod.yml logs --tail 200 -f backend bot
docker compose -f docker-compose.prod.yml logs backend | grep '"level":"error"'
```

У dev-режимі вивід `pino-pretty`, не JSON. Диск не заповниться: ротація 10 МБ × 5 файлів на сервіс.

**Архів у Cloudflare R2** (180 днів). Структура: `<R2_LOGS_PREFIX>/date=РРРР-ММ-ДД/<час>-<uuid>.log.gz`, NDJSON (по рядку на подію), файли — щогодини або по 64 МБ. Окремі файли можна скачати й з дашборда (R2 → бакет логів → Objects). Скачати й прошукати добу — будь-яким S3-клієнтом, напр. `aws` CLI (ключ R2 лише на читання, як у бекенда, — не ключ запису збирача):

```bash
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # R2_READ_* з backend/.env
aws s3 sync "s3://$R2_LOGS_BUCKET/logs/date=2026-11-28/" ./logs-day \
  --endpoint-url "https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com" --region auto
zcat ./logs-day/*.log.gz | grep '<X-Request-Id>'
zcat ./logs-day/*.log.gz | jq -c 'select(.level=="error")'
zcat ./logs-day/*.log.gz | jq -c 'select(.userId==42)'
zcat ./logs-day/*.log.gz | jq -c 'select(.service=="bot" and (.level=="warn" or .level=="error"))'
zcat ./logs-day/*.log.gz | jq -r 'select(.route=="/api/games/:id" and .status>=500) | .time' | cut -c1-15 | sort | uniq -c
```

Поля першого рівня: `level`, `service`, `env`, `msg`/`message`, `reqId`, `userId`, `route`, `status`, `durationMs`, `err`. Файли дня з'являються із затримкою до години (поточна пачка ще в буфері Vector); свіжіше — у `docker compose logs`.

## Підключення

1. Cloudflare Dashboard → R2 (акаунт той самий, що для бекапів) → **Create bucket**, наприклад `nri-logs`; Location — Automatic або підказка Western Europe. Окремий бакет потрібен, щоб ключ збирача не мав доступу до бекапів.
2. Бакет → Settings → **Object lifecycle rules** → Add rule: префікс `logs/` (значення `R2_LOGS_PREFIX`), **Delete objects after 180 days**. Це головний механізм строку зберігання; `logs-prune` у compose — лише запобіжник.
3. R2 → **Manage API tokens** → Create API token: **Object Read & Write**, «Apply to specific buckets only» → лише бакет логів. Access Key ID і Secret Access Key → `R2_LOGS_ACCESS_KEY_ID`, `R2_LOGS_SECRET_ACCESS_KEY`.
4. Для перевірок стану бекенду ([health.md](health.md)) додайте бакет логів до ключа бекенду лише на читання (`R2_READ_*`, див. [backups.md](backups.md#ключі-r2)).
5. Додайте змінні в `.env` (див. «Увімкнення»). Для застосунків ключі необов'язкові: без них вони пишуть у stdout, як і раніше.
6. `docker compose -f docker-compose.prod.yml --profile logs up -d vector logs-prune`; перевірка — `docker compose ... logs vector` і перший файл у бакеті протягом години.

## Безкоштовний план R2

За наявною інформацією (перевірте актуальні умови на cloudflare.com, сторінка цін R2, перш ніж покладатися): 10 ГБ зберігання на місяць, 1 млн операцій класу A (запис, перелік) і 10 млн класу B (читання) на місяць, вихідний трафік безкоштовний. Спільно для бекапів і логів:

- **Обсяг:** бекапи ≈17 МБ; логи — один рядок на запит, стиснений gzip, тож за 180 днів — одиниці сотень МБ навіть за помітного трафіку.
- **Операції класу A:** Vector — ≈1 запис на годину на екземпляр (≈720 на місяць); бекап — кілька на добу; перевірки стану бекенду — перелік бакетів раз на хвилину (до 4 на хвилину, ≈175 тис. на місяць). Разом — значно менше 1 млн.
- Для R2 Cloudflare може попросити прив'язати картку, навіть на безкоштовному плані. Перевищення лімітів оплачується, тож варто поставити сповіщення про витрати (Billing → Notifications).

## Поведінка при збоях

- **Немає/порожні ключі** (профіль `logs` увімкнено): Vector не стартує й пише `<ім'я> required`. Без профілю збирача ключі не потрібні.
- **R2 недоступний:** буфер архіву 512 МБ (`block`); після заповнення збирач чекає. Логи контейнерів на хості лишаються (ротація). Лікування — відновити доступ.
- Перезапуск Vector безпечний: буфер у томі `vector_data`.
- Ризик інтерполяції змінних — див. примітку в «Увімкнення».

## Увімкнення

1. У кореневому `.env` задайте **усі** змінні (шаблони — `.env*.template`): `R2_ACCOUNT_ID` (ID акаунта Cloudflare, 32 символи; той самий, що для бекапів), `R2_LOGS_BUCKET`, `R2_LOGS_ACCESS_KEY_ID`, `R2_LOGS_SECRET_ACCESS_KEY`; необов'язково `R2_LOGS_PREFIX` (за замовчуванням `logs`). Адреса бакета складається сама: `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`, регіон `auto`.
2. `docker compose -f docker-compose.prod.yml --profile logs up -d vector logs-prune`.

Без `--profile logs` збирач не запускається, і ключі не потрібні. Незадані або порожні обов'язкові змінні зупиняють Vector при завантаженні конфігу з повідомленням `<ім'я> required`.

Буфер архіву — `block` (нічого не втрачаємо, але тривала недоступність R2 після заповнення буфера 512 МБ гальмує збирач).

> Vector за замовчуванням не підставляє змінні в конфіг, тому в compose задано `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`. Збирач монтує `/var/run/docker.sock` (лише читання, але це доступ до Docker на хості) — образ закріплено тегом, конфіг у `ops/vector/vector.yaml`.
>
> Ризик підстановки: цей прапорець розкриває в конфігу будь-яку змінну з оточення контейнера; значення беруться лише з `.env` власника. Альтернатива — secret backends Vector (`SECRET[...]`).

## Kubernetes

Логи подів і так лежать на вузлах (kubelet), тож у кластері збирач — DaemonSet із `ops/vector/vector-k8s.yaml` (джерело `kubernetes_logs`, ті самі перетворення й приймач; строк 180 днів — лише правило життєвого циклу бакета, `logs-prune` у кластері немає). Маніфестів немає: розгортає Кейн; змінні — ті самі + `LOG_K8S_LABEL_SELECTOR` (за замовчуванням `app.kubernetes.io/part-of=nri` — підлаштуйте під мітки), `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`, `VECTOR_SELF_NODE_NAME` (downward API: `valueFrom.fieldRef.fieldPath: spec.nodeName`; без неї `kubernetes_logs` не знає свого вузла), hostPath `/var/log` і hostPath `/var/lib/vector`.

## Перевірка конфігу

```bash
docker run --rm -v "$PWD/ops/vector:/etc/vector:ro" -e VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true \
  -e R2_ACCOUNT_ID=x -e R2_LOGS_BUCKET=x -e R2_LOGS_ACCESS_KEY_ID=x -e R2_LOGS_SECRET_ACCESS_KEY=x \
  timberio/vector:0.62.0-alpine validate --no-environment /etc/vector/vector.yaml
```

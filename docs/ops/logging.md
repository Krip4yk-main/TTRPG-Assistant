# Збір логів (План 23)

Застосунки пишуть JSON-логи (pino) у stdout. Далі:

- **Ротація:** усі сервіси в `docker-compose*.yml` мають `json-file` з `max-size: 10m`, `max-file: 5` (до 50 МБ на сервіс).
- **Збирач (необов'язковий):** [Vector](https://vector.dev) під compose-профілем `logs` читає логи контейнерів із міткою `nri.logs=true`, розбирає JSON-рядки (не-JSON лишає як `message`), додає `service` і `env` (`DEPLOY_ENV`), якщо їх нема, і відправляє:
  1. в **Axiom** (безкоштовний план, пошук ~30 днів);
  2. в **архів R2/B2** (S3-API): `<LOG_ARCHIVE_PREFIX>/date=РРРР-ММ-ДД/*.log.gz`, файли формуються щогодини (або по 64 МБ), зберігаються назавжди.
     Обидва приймачі мають дисковий буфер (512 МБ, том `vector_data`), тож коротка недоступність не втрачає логи.

## Увімкнення

1. У кореневому `.env` задайте **усі** змінні (шаблони — `.env*.template`): `AXIOM_TOKEN` (API-токен лише з правом Ingest на датасет), `AXIOM_DATASET`, `LOG_ARCHIVE_BUCKET`, `LOG_ARCHIVE_ENDPOINT`, `LOG_ARCHIVE_ACCESS_KEY_ID`, `LOG_ARCHIVE_SECRET_ACCESS_KEY`; необов'язково `AXIOM_URL`, `LOG_ARCHIVE_REGION` (R2 — `auto`; B2 — реальний регіон бакета, напр. `us-west-004`, не `auto`), `LOG_ARCHIVE_PREFIX` (за замовчуванням `logs`, щоб не змішуватись із `nri/` бекапів; бакет можна той самий).
2. `docker compose -f docker-compose.prod.yml --profile logs up -d vector`.

Без `--profile logs` збирач не запускається, і ключі не потрібні. Незадані або порожні обов'язкові змінні зупиняють Vector при завантаженні конфігу з повідомленням `<ім'я> required`.

Буфери: Axiom — `when_full: drop_newest` (пошук другорядний, збій Axiom не має гальмувати архів); архів — `block` (нічого не втрачаємо, але тривала недоступність R2/B2 після заповнення буфера 512 МБ гальмує збирач, а з ним і Axiom, бо перетворення спільне).

> Vector за замовчуванням не підставляє змінні в конфіг, тому в compose задано `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`. Збирач монтує `/var/run/docker.sock` (лише читання, але це доступ до Docker на хості) — образ закріплено тегом, конфіг у `ops/vector/vector.yaml`.
>
> Ризик підстановки: цей прапорець розкриває в конфігу будь-яку змінну з оточення контейнера; значення беруться лише з `.env` власника. Альтернатива — secret backends Vector (`SECRET[...]`).

## Kubernetes

Логи подів і так лежать на вузлах (kubelet), тож у кластері збирач — DaemonSet із `ops/vector/vector-k8s.yaml` (джерело `kubernetes_logs`, ті самі перетворення й приймачі). Маніфестів немає: розгортає Кейн; змінні — ті самі + `LOG_K8S_LABEL_SELECTOR` (за замовчуванням `app.kubernetes.io/part-of=nri` — підлаштуйте під мітки), `VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true`, hostPath `/var/log` і том для `/var/lib/vector`.

## Перевірка конфігу

```bash
docker run --rm -v "$PWD/ops/vector:/etc/vector:ro" -e VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true \
  -e AXIOM_TOKEN=x -e AXIOM_DATASET=x -e LOG_ARCHIVE_BUCKET=x -e LOG_ARCHIVE_ENDPOINT=https://x.invalid \
  -e LOG_ARCHIVE_ACCESS_KEY_ID=x -e LOG_ARCHIVE_SECRET_ACCESS_KEY=x \
  timberio/vector:0.62.0-alpine validate --no-environment /etc/vector/vector.yaml
```

# Збірка з кореня репозиторію: docker build -f frontend/Dockerfile .
# У збірці лише середовище (NG_APP_DEPLOY_ENV, NG_APP_DEV_LOGIN); ім'я Telegram-бота й способи входу
# фронтенд бере під час запуску з GET /api/public-config.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY frontend/package.json frontend/
RUN npm ci --workspace shared --workspace frontend --include-workspace-root=false --ignore-scripts
COPY shared shared
COPY frontend frontend
ARG NG_APP_DEV_LOGIN="false"
ARG NG_APP_DEPLOY_ENV="prod"
ENV NG_APP_DEV_LOGIN=${NG_APP_DEV_LOGIN} \
    NG_APP_DEPLOY_ENV=${NG_APP_DEPLOY_ENV}
RUN npm run build -w shared
# Версія збірки (docs/ops/version.md) — якнайнижче, щоб її зміна не скидала кеш шарів вище;
# без APP_VERSION сайт бере запасну з VERSION.
COPY VERSION ./
COPY scripts/version.mjs scripts/
ARG APP_VERSION=""
ENV NG_APP_VERSION=${APP_VERSION}
RUN npm run build -w frontend

# Статика за nginx. /api і /socket.io: за BACKEND_URL (Swarm, План 72) їх передає бекенду сам nginx,
# без нього (кластер беті) — зовнішній reverse proxy. NGINX_RESOLVER — DNS для адреси бекенду (Docker).
FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
ENV BACKEND_URL="" \
    NGINX_RESOLVER="127.0.0.11"
COPY frontend/nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY frontend/nginx-backend-proxy.conf /etc/nginx/snippets/backend-proxy.conf
# Шаблон обробляє entrypoint nginx-образу (envsubst за змінною DEPLOY_ENV).
# Береться з тієї ж гілки, що й збірка (NG_APP_DEPLOY_ENV); у кластері можна перевизначити змінною DEPLOY_ENV.
ARG NG_APP_DEPLOY_ENV="prod"
ENV DEPLOY_ENV=${NG_APP_DEPLOY_ENV}
COPY frontend/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/frontend/dist/frontend/browser /usr/share/nginx/html
EXPOSE 8080
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}

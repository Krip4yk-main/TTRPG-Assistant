# Збірка з кореня репозиторію: docker build -f backend/Dockerfile .
# Міграції — не при старті бекенду, а окремий одноразовий сервіс `migrate` у docker-compose.prod.yml
# (той самий образ; backend стартує після його успішного завершення). Вручну:
#   docker run --rm --env-file backend/.env <image> node --import tsx src/db/migrate.ts
# Бекенд виконується через tsx (окремого кроку компіляції немає), shared збирається в dist.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
RUN npm ci --workspace shared --workspace backend --include-workspace-root=false --ignore-scripts
COPY shared shared
COPY backend backend
RUN npm run build -w shared && npm run typecheck -w backend

FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
RUN npm ci --omit=dev --workspace shared --workspace backend --include-workspace-root=false --ignore-scripts
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/backend/src backend/src
# Шрифт картинок прев'ю (Fixel, OFL-1.1).
COPY backend/assets backend/assets
# Тексти сайту для сторінок пошукових ботів (/api/seo) — той самий файл, що й у фронтенду.
COPY frontend/src/assets/i18n/uk.json frontend/src/assets/i18n/uk.json
COPY backend/tsconfig.json backend/
COPY tsconfig.base.json ./
# Запасна версія (збірка без APP_VERSION): scripts/version.mjs читає VERSION.
COPY VERSION ./
COPY scripts/version.mjs scripts/
USER node
WORKDIR /app/backend
EXPOSE 3000
CMD ["node", "--import", "tsx", "src/server.ts"]
# Версія збірки (docs/ops/version.md); у кінці, щоб її зміна не скидала кеш шарів вище.
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}

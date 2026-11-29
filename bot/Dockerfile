# Збірка з кореня репозиторію: docker build -f bot/Dockerfile .
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY bot/package.json bot/
RUN npm ci --workspace shared --workspace bot --include-workspace-root=false --ignore-scripts
COPY shared shared
COPY bot bot
RUN npm run build -w shared && npm run build -w bot

FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY bot/package.json bot/
RUN npm ci --omit=dev --workspace shared --workspace bot --include-workspace-root=false --ignore-scripts
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/bot/dist bot/dist
# Запасна версія (збірка без APP_VERSION): scripts/version.mjs читає VERSION.
COPY VERSION ./
COPY scripts/version.mjs scripts/
USER node
WORKDIR /app/bot
CMD ["node", "dist/bot.js"]
# Версія збірки (docs/ops/version.md); у кінці, щоб її зміна не скидала кеш шарів вище.
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}

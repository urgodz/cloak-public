# Сборка сервера.
# ВАЖНО: образ на glibc (Debian slim), НЕ alpine/musl — у @signalapp/libsignal-client
# нативный prebuild собран под glibc (нужен ld-linux-x86-64.so.2); на alpine падает
# с ERR_DLOPEN_FAILED при старте.
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Рантайм: только прод-зависимости и собранный код
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]

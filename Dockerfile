# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build -w @sfcc-arcana/server && npm run build -w @sfcc-arcana/web

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev -w @sfcc-arcana/server && npm cache clean --force
COPY --chown=node:node --from=build /app/apps/server/dist apps/server/dist
COPY --chown=node:node apps/server/drizzle apps/server/drizzle
COPY --chown=node:node --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data/keys && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "apps/server/dist/main.js"]

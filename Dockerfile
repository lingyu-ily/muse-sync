# Stage 1: Build shared, client, server & fetch default SoundFont
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install

COPY scripts ./scripts
COPY shared ./shared
COPY server ./server
COPY client ./client

ARG SOUNDFONT_URL=""
ENV SOUNDFONT_URL=${SOUNDFONT_URL}
RUN npm run setup:soundfont && npm run build

# Stage 2: Minimal production runtime
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV SERVER_PORT=3000
ENV HOST=0.0.0.0
ENV MAX_ROOMS=100
ENV DEFAULT_MAX_PLAYERS=8

COPY package.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install --omit=dev --workspace=@muse-sync/shared --workspace=@muse-sync/server

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/server/public ./server/public
COPY --from=builder /app/client/dist ./client/dist

EXPOSE 3000

CMD ["node", "server/dist/index.js"]

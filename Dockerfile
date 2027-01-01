# Stage 1: Build shared, client, server & fetch default SoundFont
FROM node:22-bookworm-slim AS builder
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
ARG SOUNDFONT_PACK="core"
ENV SOUNDFONT_URL=${SOUNDFONT_URL}
ENV SOUNDFONT_PACK=${SOUNDFONT_PACK}
RUN npm run setup:soundfont && npm run build

# Stage 2: Single-container production runtime with built-in Audiveris PDF OMR
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

ARG INSTALL_AUDIVERIS="true"
ARG INSTALL_JIANPU_OMR="true"
ARG AUDIVERIS_DEB_URL=""

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      jq \
      python3 \
      python3-venv \
      tesseract-ocr \
      tesseract-ocr-eng \
      libfreetype6 \
      fontconfig \
      libxi6 \
      libxrender1 \
      libxtst6 \
      libglib2.0-0 \
    && if [ "$INSTALL_JIANPU_OMR" = "true" ]; then \
         echo "[Muse-Sync] Installing offline Python Jianpu OMR environment"; \
         python3 -m venv /opt/jianpu-omr-venv \
         && /opt/jianpu-omr-venv/bin/pip install --no-cache-dir pymupdf opencv-python-headless numpy; \
       fi \
    && if [ "$INSTALL_AUDIVERIS" = "true" ]; then \
         ARCH="$(dpkg --print-architecture)"; \
         if [ "$ARCH" = "amd64" ]; then \
           DEB_URL="$AUDIVERIS_DEB_URL"; \
           if [ -z "$DEB_URL" ]; then \
             DEB_URL="$(curl -fsSL https://api.github.com/repos/Audiveris/audiveris/releases/latest \
               | jq -r '.assets[] | select(.name | test("ubuntu(24|22)\\.04.*\\.deb$"; "i")) | .browser_download_url' \
               | head -n 1)"; \
           fi; \
           if [ -n "$DEB_URL" ]; then \
             echo "[Muse-Sync] Installing Audiveris from $DEB_URL"; \
             mkdir -p /usr/share/desktop-directories /usr/share/applications \
             && curl -fsSL "$DEB_URL" -o /tmp/audiveris.deb \
             && apt-get install -y --no-install-recommends /tmp/audiveris.deb \
             && rm -f /tmp/audiveris.deb; \
           else \
             echo "[Muse-Sync] Warning: Audiveris .deb release asset not found; PDF OMR disabled."; \
           fi; \
         else \
           echo "[Muse-Sync] Info: Prebuilt Audiveris .deb is amd64-only (detected $ARCH); PDF OMR disabled."; \
         fi; \
       fi \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV SERVER_PORT=3000
ENV HOST=0.0.0.0
ENV MAX_ROOMS=100
ENV DEFAULT_MAX_PLAYERS=8
ENV SOUNDFONT_ON_DEMAND=true
ENV AUDIVERIS_CMD=/opt/audiveris/bin/Audiveris
ENV JIANPU_PYTHON_CMD=/opt/jianpu-omr-venv/bin/python3
ENV OMR_ENABLED=true
ENV JIANPU_OMR_ENABLED=true
ENV OMR_TIMEOUT_MS=180000
ENV OMR_MAX_PAGES=20
ENV OMR_CONCURRENCY=1

COPY package.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install --omit=dev --workspace=@muse-sync/shared --workspace=@muse-sync/server

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/server/omr ./server/omr
COPY --from=builder /app/server/assets ./server/assets
COPY --from=builder /app/server/public ./server/public
COPY --from=builder /app/client/dist ./client/dist

EXPOSE 3000

CMD ["node", "server/dist/index.js"]

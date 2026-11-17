# ── Build stage ──────────────────────────────────────────────
FROM node:22-alpine AS builder
# fontconfig + ttf-freefont: PDFKit needs fontconfig for text measurement.
RUN apk add --no-cache fontconfig ttf-freefont
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ── Runtime stage ─────────────────────────────────────────────
FROM node:22-alpine
# fontconfig + ttf-freefont: PDFKit needs fontconfig for text measurement.
RUN apk add --no-cache fontconfig ttf-freefont && fc-cache -f
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
# writable dir for generated ticket files / uploaded assets
RUN mkdir -p uploads/tickets && chown -R node:node /app
# run as non-root
USER node

EXPOSE 5001

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5001/health >/dev/null 2>&1 || exit 1

CMD ["node", "dist/server.js"]

# Stage 1: Build the React + Vite frontend
FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund --legacy-peer-deps

COPY index.html metadata.json tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

# Stage 2: Production runtime with Node 22 + FFmpeg
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=10000

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --legacy-peer-deps \
  && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY server.ts ./
COPY server ./server
COPY src/types ./src/types

RUN mkdir -p models samples data/uploads data/exports data/previews data/stems data/projects \
  && chown -R node:node /app

USER node
EXPOSE 10000

CMD ["node", "server.ts"]

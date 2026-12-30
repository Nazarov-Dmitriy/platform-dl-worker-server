FROM node:22.22.3-bookworm-slim AS build
WORKDIR /app/processor
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY processor/package.json processor/package-lock.json ./
RUN npm ci
COPY processor/src ./src
COPY processor/scripts/copy-schema.mjs ./scripts/
COPY processor/tsconfig.json ./
COPY contracts /app/contracts
COPY panel/model-compatibility.js panel/speech-status.js /app/panel/
RUN mkdir -p desktop && npm run build && npm prune --omit=dev

FROM node:22.22.3-bookworm-slim
ARG WITH_FFMPEG=0
RUN if [ "$WITH_FFMPEG" = 1 ]; then \
      apt-get update && apt-get install -y --no-install-recommends ffmpeg \
        && rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /app/processor
COPY --from=build /app/processor/package.json ./
COPY --from=build /app/processor/node_modules ./node_modules
COPY --from=build /app/processor/dist ./dist
COPY deploy/social-reserve/wait-and-run.mjs deploy/social-reserve/reserve-demand.mjs ./
ENTRYPOINT ["node", "wait-and-run.mjs"]

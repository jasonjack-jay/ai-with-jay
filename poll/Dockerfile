FROM oven/bun:1.3-slim
WORKDIR /app
COPY vendor ./vendor
COPY src ./src
ARG POLL_COMMIT=unknown
ENV POLL_COMMIT=$POLL_COMMIT
USER bun
CMD ["bun", "src/server.ts"]

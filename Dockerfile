# 빌드 단계는 굽는 기계의 아키텍처에서 돈다. 운영 의존성에 네이티브 모듈이 없고 마지막 단계에 RUN 이 없어 에뮬레이션이 필요 없다.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY protocol/package.json protocol/
COPY server/package.json server/
COPY extension/package.json extension/
COPY e2e/package.json e2e/
RUN corepack enable && corepack install

FROM base AS web
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS runtime-files
# workspace 링크를 그대로 둔다. protocol 이 node_modules 안 실제 폴더가 되면 Node 가 TS 를 실행하지 않는다.
RUN pnpm install --frozen-lockfile --prod --filter "@passknock/server..."
COPY protocol/src protocol/src
COPY server/src server/src
COPY server/web/index.html server/web/
COPY server/web/public server/web/public
COPY --from=web /app/server/web/dist server/web/dist
RUN mkdir /data

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
LABEL org.opencontainers.image.source="https://github.com/sandcorporation/passknock" \
      org.opencontainers.image.licenses="Apache-2.0"
ENV NODE_ENV=production PASSKNOCK_DB=/data/passknock.db PASSKNOCK_PORT=8080
WORKDIR /app
COPY --from=runtime-files /app /app
COPY --chmod=755 server/bin/passknock /usr/local/bin/passknock
COPY --from=runtime-files --chown=node:node /data /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PASSKNOCK_PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/src/main.ts"]

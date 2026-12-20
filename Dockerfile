FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/app/data

ARG APK_MIRROR=""

RUN if [ -n "$APK_MIRROR" ]; then sed -i "s|https://dl-cdn.alpinelinux.org|${APK_MIRROR}|g" /etc/apk/repositories; fi \
    && apk add --no-cache openssh-client sshpass samba-client \
    && mkdir -p /app/data \
    && chown -R node:node /app

COPY --chown=node:node package.json LICENSE ./
COPY --chown=node:node core ./core
COPY --chown=node:node plugins ./plugins
COPY --chown=node:node extensions ./extensions
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
COPY --chown=node:node scripts ./scripts
RUN node scripts/build-assets.mjs && chown -R node:node /app/public/asset-manifest.json

USER node

EXPOSE 8787

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/livez').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/index.mjs"]

# Pin the tested Node image; BASE_IMAGE can point to an equivalent local mirror.
ARG BASE_IMAGE=docker.m.daocloud.io/library/node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
FROM ${BASE_IMAGE}
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG DEBIAN_MIRROR=https://mirrors.aliyun.com
WORKDIR /app
RUN mkdir -p /etc/ssl/certs \
    && node -p "require('node:tls').rootCertificates.join('\n')" > /etc/ssl/certs/ca-certificates.crt \
    && sed -i "s@http://deb.debian.org@${DEBIAN_MIRROR}@" /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends python3 python3-docx python3-matplotlib python3-graphviz graphviz fonts-noto-cjk poppler-utils curl jq \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json .npmrc ./
COPY packages ./packages
COPY patches ./patches
RUN npm ci --registry=${NPM_REGISTRY} --ignore-scripts --no-audit --no-fund
COPY scripts ./scripts
COPY build ./build
COPY docs ./docs
COPY src/shared ./src/shared
COPY brand.config.json ./
RUN npx patch-package --error-on-fail && npm run ui:prepare \
    && npm_config_registry=${NPM_REGISTRY} HQHARNESS_CLI_PREPARE_RUNTIME=node npm run huaqing-cli:prepare \
    && chmod -R a+rX /app/.build/huaqing-cli
COPY deploy/web ./deploy/web
RUN sh /app/deploy/web/install-reception-cli.sh
ENV NODE_ENV=production DSH_HOME=/data/harness \
    HUAQING_CONFIG_HOME=/data/oa HUAQING_STATE_HOME=/data/oa/state \
    HUAQING_PROFILE=oa-test HUAQING_CREDENTIAL_STORE=encrypted-file \
    HUAQING_CREDENTIAL_MASTER_KEY_FILE=/run/secrets/oa-master-key \
    HQHARNESS_MODEL_KEY_FILE=/run/secrets/model-api-key TZ=Asia/Shanghai
EXPOSE 3080
USER node
ENTRYPOINT ["node", "/app/deploy/web/entrypoint.mjs"]

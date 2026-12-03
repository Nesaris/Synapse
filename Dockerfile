# syntax=docker/dockerfile:1
# SYNAPSE : Node seul, aucune dépendance d'exécution (node:sqlite, FTS5,
# Argon2id et le socle commun sont dans le moteur ou dans le dépôt). Image de
# base épinglée par empreinte (index multi-architecture amd64 + arm64) : une
# étiquette peut être déplacée, une empreinte non.
ARG NODE_IMAGE=node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
FROM ${NODE_IMAGE}
# Paquets du système à jour, et pas de npm, npx, corepack ni yarn : le service
# n'a aucune dépendance npm, ils n'ont rien à faire dans l'image.
# Le jour de la mise à niveau est passé par la publication : la couche n'est
# jamais reprise d'un cache plus ancien que ce jour.
ARG MISE_A_NIVEAU=inconnu
RUN : "$MISE_A_NIVEAU" && apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
# Même utilisateur qu'en 1.x (10001) : le volume de données existant reste lisible.
RUN apk add --no-cache tini \
 && addgroup -S -g 10001 synapse && adduser -S -G synapse -u 10001 -H -s /sbin/nologin synapse \
 && mkdir -p /data && chown synapse:synapse /data && chmod 700 /data \
 # Aucun programme setuid ou setgid : personne ne redevient root.
 && find / -xdev -perm /6000 -type f -exec chmod a-s {} +
WORKDIR /app
COPY package.json nouveautes.json ./
COPY socle ./socle
COPY src ./src
COPY ui ./ui
# 4.5.0 : la mesure de l’index vectoriel sur la vraie base (lecture seule)
COPY outils/mesure-vecteurs.js ./outils/mesure-vecteurs.js
USER synapse
ENV NODE_ENV=production PORT=8140 UI_DIR=/app/ui DB_FILE=/data/synapse.db \
    OLLAMA_URL=http://ollama:11434 EMBED_MODEL=nomic-embed-text
EXPOSE 8140
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8140/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/entree.mjs"]

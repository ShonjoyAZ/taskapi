# syntax=docker/dockerfile:1

FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    TASKAPI_DATA=/data/tasks.json

WORKDIR /app

# No `npm install`: the service has zero runtime dependencies.
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node openapi.yaml ./
COPY --chown=node:node examples ./examples

# The image already ships an unprivileged "node" user (uid 1000).
RUN mkdir -p /data && chown node:node /data

USER node

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]

# Backend image for Part 5. Built from backend/, run by docker/docker-compose.yml.
#
#   docker build -t lab-api ./backend
#
# -slim, not the full image: fewer packages means a smaller attack surface and
# fewer CVEs to answer for in `npm audit` / image scans.
FROM node:22-bookworm-slim

WORKDIR /app

# Copy the manifests first so this layer is cached: the (slow) install is only
# redone when a dependency actually changes, not on every source edit.
COPY package*.json ./

# `npm ci`, not `npm install`: it installs exactly what package-lock.json pins,
# so the image cannot silently pick up a newer (or tampered) version.
# --omit=dev keeps development tooling out of a production image.
RUN npm ci --omit=dev

# Only what the service needs at runtime. No .env, no deploy/, no tests, no
# .git - see .dockerignore. Secrets are injected as environment variables at
# run time, never baked into a layer (layers are readable by anyone with the
# image).
COPY src ./src
COPY scripts ./scripts
COPY sql ./sql

# Drop root. The node image ships an unprivileged `node` user; if the process
# is ever compromised it cannot write to the image or install packages.
USER node

# Documentation for the reader and for `docker inspect`: it publishes nothing
# on its own. The compose file deliberately only `expose`s this port on the
# lab-net bridge, so the backend is unreachable from outside the Docker host.
EXPOSE 8000

# Exec form, so node is PID 1 and receives SIGTERM directly from `docker stop`
# (the shell form would swallow it and the container would be killed instead).
CMD ["node","src/server.js"]

# "web" image for Part 5: Nginx serving the built React app.
# Build context is the repository root (see docker-compose.yml), so the VM only needs
# `git clone` + Docker: no Node.js on the host. Node is used in the first stage only
# and is not part of the final image.

# --- stage 1: build the frontend ------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY frontend/package*.json ./
RUN npm ci                      # exactly the versions pinned in package-lock.json
COPY frontend/ ./
RUN npm run build               # writes /src/dist

# --- stage 2: serve it -----------------------------------------------------------
FROM nginx:stable
COPY --from=build /src/dist /usr/share/nginx/html
# nginx.conf and the certificate are mounted at run time by docker-compose.yml.

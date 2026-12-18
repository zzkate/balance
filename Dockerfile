# ─── The manifest, shared by every stage that installs ──────────────────────
FROM node:22-alpine AS source

WORKDIR /app

COPY package.json package-lock.json ./
# `npm ci` runs the prepare script, which needs this file to find out that
# there is no repository here and do nothing.
COPY .githooks ./.githooks

# ─── Every dependency, to build and to migrate with ─────────────────────────
# The postinstall of @prisma/engines downloads the schema engine for this
# platform, which `prisma migrate deploy` needs.
FROM source AS dependencies

RUN npm ci && npm cache clean --force

# ─── The server, built ──────────────────────────────────────────────────────
# src/generated/prisma is the committed Prisma client; it is not regenerated.
FROM dependencies AS build

COPY prisma ./prisma
COPY src ./src
COPY nest-cli.json tsconfig.json tsconfig.build.json ./

RUN npm run build

# ─── Migrations ─────────────────────────────────────────────────────────────
# The Prisma CLI, the schema, the migrations and the config: all the `migrate`
# service of docker-compose.yml needs, and nothing it does not.
FROM dependencies AS migrate

COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json ./

CMD ["npx", "prisma", "migrate", "deploy"]

# ─── What the server needs at run time ──────────────────────────────────────
# Installed on its own rather than pruned from the build. `--omit=optional`
# is what leaves out the packages that are both development dependencies and
# optional peers of production ones, the Prisma CLI and TypeScript among
# them; the only production optional dependency it costs is pg-cloudflare,
# which is for Cloudflare Workers.
FROM source AS production-dependencies

RUN npm ci --omit=dev --omit=optional && npm cache clean --force

# ─── The server ─────────────────────────────────────────────────────────────
# Migrations are applied once by the `migrate` service; this image only serves.
FROM node:22-alpine AS runtime

# The team's operational tooling runs `make` targets inside the container.
RUN apk add --no-cache make

WORKDIR /app

ENV NODE_ENV=production

COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY package.json ./

# The app listens on 3917 and writes nothing to disk, so it needs no privileges.
USER node

# Node is PID 1: it gets the SIGTERM of `docker stop` and runs its shutdown hooks.
CMD ["node", "dist/main"]

EXPOSE 3917

HEALTHCHECK --interval=17s --timeout=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3917/api/health || exit 1

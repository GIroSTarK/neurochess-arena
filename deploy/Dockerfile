# syntax=docker/dockerfile:1
FROM node:24.22.1-bookworm-slim@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205 AS base
WORKDIR /app
RUN npm install --global npm@11.21.3
COPY package.json package-lock.json ./
COPY packages/config/package.json packages/config/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/chess/package.json packages/chess/package.json
COPY packages/database/package.json packages/database/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

FROM base AS build
RUN npm ci
COPY packages packages
COPY apps apps
COPY vendor vendor
COPY tsconfig.json ./
COPY LICENSE README.md THIRD_PARTY_NOTICES.md .env.example .nvmrc ./
COPY docs/licensing.md docs/development.md ./docs/
COPY docs/reference/migrations.md ./docs/reference/
ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ENV SANDBOX_ENABLED=false
RUN node --input-type=module -e "import { parseWebEnvironment } from './apps/web/src/app/env.ts'; const env = parseWebEnvironment(process.env); if (!env.VITE_API_BASE_URL.startsWith('https://')) throw new Error('INVALID_PRODUCTION_API_ORIGIN');" && npm run build

FROM base AS runtime-dependencies
# Unselected workspace/dev edges otherwise keep optional peers such as Vitest in the API tree.
# Only these intermediate manifests change; npm ci still validates the committed lockfile.
RUN npm pkg delete devDependencies workspaces \
    && npm pkg set 'workspaces[0]=packages/contracts' 'workspaces[1]=packages/chess' 'workspaces[2]=packages/database' 'workspaces[3]=apps/api' \
    && npm pkg delete devDependencies --workspaces \
    && npm ci --omit=dev --omit=optional --ignore-scripts

FROM node:24.22.1-bookworm-slim@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205 AS api
WORKDIR /app
ENV NODE_ENV=production API_HOST=0.0.0.0 API_PORT=3001 SANDBOX_ENABLED=false
COPY --from=runtime-dependencies /app/node_modules ./node_modules
COPY --from=runtime-dependencies /app/package.json ./package.json
COPY --from=build /app/LICENSE /app/THIRD_PARTY_NOTICES.md ./
COPY --from=runtime-dependencies /app/apps/api ./apps/api
COPY --from=runtime-dependencies /app/packages/contracts ./packages/contracts
COPY --from=runtime-dependencies /app/packages/chess ./packages/chess
COPY --from=runtime-dependencies /app/packages/database ./packages/database
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/chess/dist ./packages/chess/dist
COPY --from=build /app/packages/database/dist ./packages/database/dist
COPY --from=build /app/packages/database/drizzle ./packages/database/drizzle
USER node
EXPOSE 3001
CMD ["node", "apps/api/dist/server.js"]

FROM caddy:2.11.7-alpine@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f AS web
COPY --from=build /app/apps/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile

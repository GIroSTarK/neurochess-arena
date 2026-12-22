# Neurochess Arena

Neurochess Arena is a web application for watching and comparing large language models while they play chess. AI versus AI is the flagship experience, supported by AI versus human and private online human versus human games.

Implementation status and next milestones live in the [roadmap](docs/roadmap.md).

## Prerequisites

- Node.js 24 (24.15 or newer)
- npm 11
- Docker with Docker Compose
- `tar` on PATH for source distribution archives (included with current Windows and the deployment image)

The repository is an npm workspaces monorepo. Dependency versions are locked in `package-lock.json` and the database runs locally through Docker Compose.

## Quick start

Install dependencies and create a local environment file:

```powershell
npm ci
Copy-Item .env.example .env
```

On macOS or Linux, use `cp .env.example .env` instead of `Copy-Item`.

Set `BETTER_AUTH_SECRET` in `.env` to at least 32 cryptographically random characters before starting the API. This cross-platform command fills the empty example value without printing the secret or replacing an existing one:

```text
node --input-type=module -e "import { randomBytes } from 'node:crypto'; import { readFileSync, writeFileSync } from 'node:fs'; const path = '.env'; const text = readFileSync(path, 'utf8'); if (/^BETTER_AUTH_SECRET=(?=\r?$)/m.test(text) === false) throw new Error('Expected an empty BETTER_AUTH_SECRET'); writeFileSync(path, text.replace(/^BETTER_AUTH_SECRET=(?=\r?$)/m, 'BETTER_AUTH_SECRET=' + randomBytes(32).toString('base64')));"
```

Keep this value stable across restarts. See the [environment contract](docs/development.md#environment-contract) for optional sign-in, email, and saved-credential configuration.

Start PostgreSQL, apply migrations, and run both applications:

```text
npm run infra:up
npm run db:migrate
npm run dev
```

The development services are available at:

- web: `http://localhost:5173`
- API liveness: `http://localhost:3001/health`
- API readiness: `http://localhost:3001/ready`

`npm run infra:down` stops PostgreSQL but preserves its named data volume.

The development sandbox is disabled by default. Set `SANDBOX_ENABLED=true` in your local `.env` and restart both the API and Vite. For a built preview, rebuild the web bundle and restart the API. See the [sandbox walkthrough](docs/reference/browser.md#sandbox-ui) for play, paused recovery, lifecycle controls, and private replay/export. Production cannot enable it.

## Verification

For a clean checkout, follow [fresh-install acceptance](docs/reference/testing.md#fresh-install-and-migration-acceptance) for environment setup, migrations, browser checks and smoke testing.

For routine changes, use `npm run test:unit` for database-free checks. The [full verification baseline](docs/development.md#verification) includes PostgreSQL integration tests. Configure `TEST_DATABASE_URL` for the [disposable test databases](docs/reference/testing.md#postgresql-integration-tests), then run the local checks.

```text
npm run infra:test:up
npm run verify
```

Run [browser acceptance](docs/reference/testing.md#browser-installation) separately. After a build, `npm start` is available for interactive preview. Stop any development or preview servers before `npm run smoke`, which starts its own API and preview against the running, migrated database selected by `DATABASE_URL`.

## Database workflow

Drizzle schema source and migrations live in `packages/database`. Follow the [migration guide](docs/development.md#migrations) to generate, review and apply forward migrations, and check [upgrade compatibility](docs/reference/migrations.md) before deploying.

## Workspace boundaries

```text
apps/web           React, Vite, Tailwind CSS, browser state
apps/api           Fastify, server-side orchestration
packages/chess     Deterministic chess domain
packages/client    Framework-independent HTTP and WebSocket client
packages/contracts Runtime-validated transport contracts
packages/database  Drizzle, PostgreSQL, repositories, and migrations
packages/config    Shared TypeScript, lint, format, and test configuration
```

Automated architecture checks keep the browser out of API and database code, prevent shared packages from importing applications, reject cycles, and require consumers to use package public entrypoints.

## Security model

Environment files are ignored by Git. API startup validates configuration without printing values, request logging strips URL queries and redacts credential-like fields, and errors use a safe public response contract.

Raw provider keys must never be committed, logged, included in analytics, or stored in browser persistence. See [ADR-0004](docs/decisions/0004-bring-your-own-key-security.md) for the credential policy and the [rotation runbook](docs/credential-rotation.md) for offline maintenance.

## Project documentation

Start with the [documentation index](docs/README.md) for task-based reading paths and reference ownership.

- [Product specification](docs/product.md)
- [Interaction contract](docs/interaction.md)
- [Design system](docs/design-system.md)
- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md)
- [Development guide](docs/development.md)
- [Production operations](docs/operations.md)
- [Backup and recovery](docs/recovery.md)
- [Architecture decisions](docs/decisions/README.md)
- Instructions for coding agents: [repository](AGENTS.md) and [frontend](apps/web/AGENTS.md)

## License

Copyright (C) 2026 Illya Katynskyi.

Neurochess Arena's original code, configuration and documentation are licensed
under the GNU General Public License, **version 3 only** (`GPL-3.0-only`). You may
redistribute and modify the program under those terms. It comes without any
warranty; see [LICENSE](LICENSE) for the full terms.

[Third-party components](THIRD_PARTY_NOTICES.md) retain their own licenses.
Production builds include a **Licenses and source** page with the matching
application source download, dependency/font notices and Stockfish materials.
See the [licensing and distribution policy](docs/licensing.md) before publishing.

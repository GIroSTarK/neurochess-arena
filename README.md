# Neurochess Arena

Neurochess Arena is a web application for watching and comparing large language models while they play chess. AI versus AI is the flagship experience, supported by AI versus human and private online human versus human games.

Implementation status and next milestones live in the [MVP roadmap](docs/roadmap.md).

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

`npm test` includes real PostgreSQL integration tests. Ensure `.env` contains the explicit `TEST_DATABASE_URL` from `.env.example`, then run the local baseline:

```text
npm run infra:test:up
npm run verify
```

Run browser acceptance separately. On Windows, first follow the [Linux browser-server instructions](docs/reference/testing.md#windows-browser-server): native Windows WebKit does not cover the required keyboard journey. On a clean Linux host, follow [browser installation](docs/reference/testing.md#browser-installation) to include OS dependencies. With system dependencies already installed, run the following commands.

```text
npm exec playwright -- install chromium firefox webkit
npm run test:e2e
```

The repository also exposes the required checks individually:

```text
npm run lint
npm run typecheck
npm test
npm run build
```

After a successful build, `npm start` runs the compiled API and the Vite production preview. With PostgreSQL running, `npm run smoke` checks both built services.

Use `npm run test:unit` for database-free checks. The [disposable test databases](docs/reference/testing.md#postgresql-integration-tests) use a primary instance on port 5433 by default and two shards on dynamically assigned loopback ports. They share no storage with the development database.

The [browser suite](docs/reference/testing.md#browser-tests) starts isolated Fastify/Vite services on localhost ports 3101, 5174 and 5175. It covers desktop and mobile touch gameplay, promotion, keyboard navigation, responsive layouts, and automated accessibility. Browser traces are disabled to avoid recording guest cookie headers.

## Database workflow

Drizzle schema source and migrations live in `packages/database`. Use:

```text
npm run db:generate -- --name <migration-name>
npm run db:check
npm run db:migrate
npm run db:studio
```

Review generated SQL before applying or committing it. Do not use `drizzle-kit push`, and never edit an already-applied migration; add a forward migration instead.

See the [migration guide](docs/development.md#migrations) for the workflow and [migration reference](docs/reference/migrations.md) for compatibility requirements.

## Workspace boundaries

```text
apps/web           React, Vite, Tailwind CSS, browser state
apps/api           Fastify, server-side orchestration
packages/chess     Deterministic chess domain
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
- [Design system](docs/design-system.md)
- [Architecture](docs/architecture.md)
- [MVP roadmap](docs/roadmap.md)
- [Development guide](docs/development.md)
- [Production operations](docs/operations.md)
- [Backup and recovery](docs/recovery.md)
- [Architecture decisions](docs/decisions/README.md)
- [Instructions for coding agents](AGENTS.md)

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

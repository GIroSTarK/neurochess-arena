# Development guide

Start here for local setup, contribution boundaries, verification and schema changes. Use the focused references for [HTTP and WebSocket contracts](reference/http-api.md), [provider adapters and pricing](reference/providers.md), [browser integration](reference/browser.md), and [test environments and acceptance](reference/testing.md). Product behavior, architecture and release status remain in their [canonical documents](../AGENTS.md#sources-of-truth).

## Pre-release compatibility

Until the [first public release](roadmap.md#phase-6--frontend-redesign), support only the current contracts. Change producers, consumers, tests and documentation together. Remove superseded formats and aliases in the same change.

Keep the [migration journal](reference/migrations.md#supported-starting-points) forward-only. Verify fresh installation, upgrades within that journal and recovery of the current build. Follow the [API rollout policy](reference/http-api.md#compatibility-and-rollout) for client changes.

## Local setup

Follow the [quick start](../README.md#quick-start) with Node.js 24 (24.15 or newer) and npm 11. The API reads the root `.env`. Create it only if absent. When updating a checkout, add missing settings from `.env.example` without replacing existing values. Set `BETTER_AUTH_URL` to the API origin and keep `BETTER_AUTH_SECRET` stable. Never commit production credentials. See [environment settings](#environment-contract) and [optional account services](#local-account-services). Compose publishes development PostgreSQL on `127.0.0.1` only.

### Starting the web app

Check [Phase 6 availability](roadmap.md#phase-6--frontend-redesign) first. With a web entry point, choose one startup path after migration.

- **Development** — `npm run dev` starts shared package watchers, the API and Vite. Open `http://localhost:5173`.
- **Preview** — stop development servers and run `npm start` after a full web build.

Both paths start the API. Stop any standalone API process first.

### Toolchain and dependencies

Build, watch, and type-check commands use the stable TypeScript 7 compiler through the `@neurochess/tsc` npm alias, which provides `tsc`. The project-scoped name leaves the `@typescript/native` optional peer for typescript-eslint's experimental backend uninstalled. Keep `typescript` aliased to `@typescript/typescript6` so ESLint and dependency-cruiser can use the TypeScript 6 compiler API. See the [upstream compatibility guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-60).

Review root `overrides` against the installed upstream dependency ranges during upgrades. Drizzle Kit's deprecated `@esbuild-kit/esm-loader` / `@esbuild-kit/core-utils` dependency chain still requests esbuild 0.18; retain the scoped override selecting 0.25.12 to address [GHSA-67mh-4wv8-2f99](https://github.com/evanw/esbuild/security/advisories/GHSA-67mh-4wv8-2f99). Remove it only once upstream no longer requires the affected range. The loader deprecation warnings remain until Drizzle Kit removes those dependencies. Inspect audit recommendations before using `npm audit fix --force`, which may select incompatible releases.

Use `npm ls --all`, `npm outdated --workspaces --include-workspace-root`, and `npm find-dupes --package-lock-only` when reviewing dependencies. Matching declarations in separate workspaces express each package's own requirements; they do not imply separate installed copies. Keep incompatible transitive version ranges separate instead of adding overrides solely to force deduplication.

Declare web-only build tools and React types in `apps/web`. Keep shared lint, formatting and test tools at the root. Both manifests pin the same Vite version because the web build, browser test server and root smoke check use it directly.

`allowScripts` approves esbuild's binary installation for the exact versions in the lockfile. After upgrading dependencies, inspect `npm approve-scripts --allow-scripts-pending` and review changed install scripts before updating those pins. Verify with `npm ci` and `npm audit`.

### Code formatting

Use `npm run format` for Prettier and `npm run lint:fix` for ESLint fixes, including import sorting and blank lines. The [shared ESLint rules](../packages/config/eslint/index.mjs) require a blank line after the last import, between consecutive function declarations and before `return` and `throw`.

Leave a blank line around `if`, `for` and `while` statements with braced bodies and around all `if/else`, `do/while` and `try` statements. Unbraced guards can stay together even when Prettier wraps them across lines.

`npm ci` installs the [Husky pre-commit hook](../.husky/pre-commit) for development. [Hook installation](../.husky/install.mjs) skips Husky for production installs (`npm ci --omit=dev` or `NODE_ENV=production`). CI and [source builds without Git](licensing.md) set `HUSKY=0` to skip it.

The hook runs [lint-staged](../package.json) on staged files and temporarily hides unstaged edits to tracked files so they cannot influence type-aware fixes. For TypeScript and JavaScript (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`), ESLint applies fixes before Prettier runs. Remaining ESLint errors or warnings block the commit. CSS, JSON, Markdown and YAML (`.yaml`, `.yml`) go through Prettier alone.

## Environment contract

| Variable                                                    | Consumer    | Purpose                                                                                                                                                                  |
| ----------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                  | API, tools  | `development` (API default), `test`, or `production`                                                                                                                     |
| `NODE_TLS_REJECT_UNAUTHORIZED`                              | Node, tools | Leave unset. See [database TLS checks](#database-tls-checks) for enforcement.                                                                                            |
| `API_HOST`                                                  | API         | Nonempty Fastify listen address. Defaults to `127.0.0.1`                                                                                                                 |
| `API_PORT`                                                  | API         | Fastify listen port, 1–65535. Defaults to 3001                                                                                                                           |
| `TRUSTED_PROXY_IP`                                          | API         | Exact direct reverse-proxy IPv4/IPv6 address; required in production, unset for direct local development requests                                                        |
| `WEB_ORIGIN`                                                | API         | Exact browser origin allowed by CORS. Defaults to `http://localhost:5173`                                                                                                |
| `BETTER_AUTH_URL`                                           | API         | Explicit public API origin; auth is mounted at `/api/auth`                                                                                                               |
| `BETTER_AUTH_SECRET`                                        | API         | Required random signing/encryption secret, at least 32 Unicode code points and at least 32 UTF-16 units after trimming                                                   |
| `CREDENTIAL_ENCRYPTION_KEY_ID`, `CREDENTIAL_ENCRYPTION_KEY` | API         | Optional complete pair enabling provider-key saving: 1–64 ASCII letters/digits/underscore/hyphen identifier and canonical base64 of exactly 32 random bytes; server-only |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                  | API         | Optional server-only pair for [Google sign-in](#oauth-clients). Each value is 1–4,096 printable non-space ASCII characters                                               |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                  | API         | Optional server-only pair for [GitHub sign-in](#oauth-clients). Same limits as Google                                                                                    |
| `AUTH_EMAIL_TRANSPORT`                                      | API         | `disabled` (default outside production) or `smtp`; production requires `smtp`                                                                                            |
| `AUTH_EMAIL_FROM`                                           | API         | One valid sender email address up to 254 characters, required with SMTP                                                                                                  |
| `SMTP_HOST`                                                 | API         | SMTP hostname or IP, without a URL, credentials, or path; required with SMTP                                                                                             |
| `SMTP_PORT`                                                 | API         | SMTP port, 1–65535; defaults to 587                                                                                                                                      |
| `SMTP_SECURITY`                                             | API         | `starttls` (default), `tls`, or `none` for unauthenticated loopback SMTP outside production only                                                                         |
| `SMTP_USER`, `SMTP_PASSWORD`                                | API         | Optional server-only SMTP pair. Supply both or neither. User 1–1,024 and password 1–4,096 Unicode code points                                                            |
| `DATABASE_URL`                                              | API, tools  | PostgreSQL connection URL. See [TLS checks](#database-tls-checks)                                                                                                        |
| `LOG_LEVEL`                                                 | API         | `fatal`, `error`, `warn`, `info` (default), `debug`, `trace` or `silent`                                                                                                 |
| `GUEST_SESSION_TTL_SECONDS`                                 | API         | Inactivity expiry in seconds. [Production](product.md#navigation-and-guest-access) enforces the default 86400 at startup. Development and tests allow 1–31536000.        |
| `VITE_API_BASE_URL`                                         | web         | Public HTTPS API origin (HTTP allowed only for `localhost`), without credentials, non-root paths, query, or fragment                                                     |
| `POSTGRES_*`                                                | Compose     | Local database name, user, password, and port                                                                                                                            |
| `TEST_DATABASE_URL`                                         | Tests       | Explicit [disposable PostgreSQL URL and naming rules](reference/testing.md#postgresql-integration-tests). No fallback                                                    |
| `TEST_POSTGRES_PORT`                                        | Compose     | Separate test-service port, defaults to 5433                                                                                                                             |

[API configuration](../apps/api/src/env.ts) errors contain variable names only. Never add server secrets to a `VITE_` variable.

The web entrypoint must validate `VITE_API_BASE_URL` before creating the router or API clients. Invalid origins render the localized configuration error with the variable name only. The HTTP exception is exactly `localhost`, not loopback IPs, LAN addresses, or localhost subdomains; a root trailing slash is allowed. Use non-secret fixtures for local HTTP tests. Use HTTPS for live provider credentials.

The API's `BETTER_AUTH_URL` and `WEB_ORIGIN` accept HTTPS, or HTTP `localhost` outside production. Each must equal the serialized `URL.origin` exactly. Use a lowercase hostname and omit default ports, including `:443` for HTTPS. Credentials, paths, trailing slashes, wildcards, queries and fragments are rejected. Production enforces HTTPS and same-site browser/API origins, including private public-suffix entries. Use `localhost` consistently during development.

Trusted auth origins and credentialed CORS use the exact `WEB_ORIGIN`, never a request-supplied Host or forwarded header. Production requires the direct proxy address in `TRUSTED_PROXY_IP`. Leave it unset for direct local requests. The [proxy trust contract](reference/runtime.md#proxy-trust) defines forwarded client-IP validation and the shared identity used by auth, HTTP limits and socket admission.

Expose only public `VITE_` variables to the browser. Restart Vite after changing them or rebuild the production bundle.

### Database TLS checks

With `NODE_ENV=production`, the API, migrator and [Drizzle Kit configuration](../packages/database/drizzle.config.ts) (including Studio) require [verified database TLS](../packages/database/src/database-url.ts). Use exactly one `sslmode=verify-full`, optionally with a mounted `sslrootcert`. Omit `ssl` and `uselibpqcompat`. These entry points reject `NODE_TLS_REJECT_UNAUTHORIZED=0` in production.

[Credential rotation](credential-rotation.md) and [restore reconciliation](architecture/identity-and-credentials.md#reconciling-restored-data) enforce both checks regardless of `NODE_ENV`. Set their environment directly. These tools and Drizzle Kit run separately from API startup.

## Local account services

### Email delivery

For a development SMTP mailbox listening on loopback port 1025, set `AUTH_EMAIL_TRANSPORT=smtp`, `AUTH_EMAIL_FROM=accounts@example.com`, `SMTP_HOST=localhost`, `SMTP_PORT=1025`, and `SMTP_SECURITY=none`. Leave both credential variables unset. The API does not log message bodies or links; inspect mail through your local SMTP server's mailbox. The default `disabled` setting keeps email routes closed and leaves guest flows and session lookup/sign-out available.

For an external SMTP service, configure its host, port, sender address, and credentials through the local environment or deployment secret storage. Select `starttls` (usually port 587) or `tls` (usually port 465). TLS certificates are verified. Plaintext is allowed only for unauthenticated loopback delivery outside production. Production rejects a disabled sender, missing required fields, incomplete credentials, or plaintext transport. There is no runtime in-memory or console sender.

See the [email API](reference/http-api.md#emailpassword-api) for link handling and generic acknowledgements.

### OAuth clients

Set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and/or both `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Omit an entire pair to disable that provider; partial, blank, whitespace-containing, or control-character values fail startup without printing their contents. Keep secrets in the server environment or deployment secret storage. The callback URL is derived from validated `BETTER_AUTH_URL`, never a request Host or a separate redirect setting.

1. In [Google Cloud Console](https://console.cloud.google.com/apis/credentials), configure the OAuth consent screen/audience and a **Web application** OAuth client. Add `${BETTER_AUTH_URL}/api/auth/callback/google` as an authorized redirect URI (locally `http://localhost:3001/api/auth/callback/google`). Configure test users while the app is in testing. The API requests only `openid email profile`, online access, and no incremental grant expansion. See [Google setup](https://better-auth.com/docs/authentication/google).
2. In [GitHub Developer Settings](https://github.com/settings/developers), create an **OAuth App**, set the homepage to `WEB_ORIGIN`, and the authorization callback to `${BETTER_AUTH_URL}/api/auth/callback/github` (locally `http://localhost:3001/api/auth/callback/github`). Use separate apps for local and production callbacks. Only `user:email` is requested. No repository access or private-profile scope is needed. See [GitHub OAuth authorization](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps).
3. Apply migrations and restart the API with the matching credentials. Use HTTPS and same-site browser/API origins in deployment; use `localhost` consistently for local Secure cookies. Keep callbacks free of query/fragment additions in both consoles.

When the [sign-in screen is available](roadmap.md#phase-6--frontend-redesign), start OAuth at `/auth/sign-in`. See the [OAuth API](reference/http-api.md#google-and-github-oauth) for state and redirects and [release checks](reference/testing.md#release-acceptance) for live consent verification.

## Root commands

Check [web and test availability](roadmap.md#phase-6--frontend-redesign) before running web or browser commands.

| Command                        | Purpose                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `npm run dev`                  | Build and watch shared packages, start the API and Vite                                                    |
| `npm run build:packages`       | Compile contracts, client, chess and database packages. `predev` runs this automatically.                  |
| `npm run build`                | Build the packages and API. See [Phase 6](roadmap.md#phase-6--frontend-redesign) for web output            |
| `npm start`                    | Run the API and preview an existing web build                                                              |
| `npm run lint`                 | Run ESLint with zero warnings                                                                              |
| `npm run lint:fix`             | Apply ESLint fixes and report remaining errors or warnings                                                 |
| `npm run typecheck`            | Type-check project references and tests                                                                    |
| `npm test`                     | Run unit, PostgreSQL integration, and dependency-boundary checks                                           |
| `npm run test:unit`            | Run database-free unit tests                                                                               |
| `npm run test:discovery`       | Check that every Vitest file belongs to exactly one project                                                |
| `npm run test:watch -- <path>` | Watch a unit test file or directory                                                                        |
| `npm run test:changed`         | Run unit tests affected by local changes                                                                   |
| `npm run test:integration`     | Run required PostgreSQL-backed tests; fail if unavailable                                                  |
| `npm run test:integration:all` | Run all integration tests, using isolated Compose shards when available                                    |
| `npm run test:architecture`    | Check dependency boundaries and their fixtures                                                             |
| `npm run test:e2e`             | Run desktop/mobile browser gameplay and accessibility checks                                               |
| `npm run test:performance`     | Report initial bundle size and check engine, worker and replay budgets                                     |
| `npm run benchmark:backend`    | Measure [local backend performance](reference/testing.md#backend-benchmark) on disposable PostgreSQL       |
| `npm run benchmark:sql`        | Inspect [SQL plans and foreign key costs](reference/testing.md#backend-benchmark) on disposable PostgreSQL |
| `npm run format`               | Rewrite files using Prettier                                                                               |
| `npm run format:check`         | Verify Prettier formatting                                                                                 |
| `npm run docs:check`           | Run [documentation checks](reference/testing.md#documentation-checks)                                      |
| `npm run api:spec`             | Generate and validate the [private OpenAPI document](reference/http-api.md#private-openapi-document)       |
| `npm run api:spec:check`       | Regenerate OpenAPI and check the [reviewed digest](reference/testing.md#openapi-verification)              |
| `npm run verify:static`        | Check formatting, documentation, OpenAPI, lint, types and test discovery                                   |
| `npm run verify`               | Run static checks, tests and build                                                                         |
| `npm run smoke`                | Start and probe both built services                                                                        |
| `npm run infra:up`             | Start and health-check PostgreSQL                                                                          |
| `npm run infra:test:up`        | Start the three disposable test PostgreSQL instances                                                       |
| `npm run infra:test:down`      | Stop only the test databases and discard their temporary data                                              |
| `npm run infra:down`           | Stop PostgreSQL while preserving data                                                                      |
| `npm run db:generate -- ...`   | Generate a named Drizzle migration                                                                         |
| `npm run auth:generate`        | Regenerate Better Auth's Drizzle schema without database access                                            |
| `npm run db:check`             | Check migration metadata for consistency                                                                   |
| `npm run db:migrate`           | Apply pending migrations                                                                                   |
| `npm run db:studio`            | Open Drizzle Studio                                                                                        |

## Dependency direction

- Follow the [browser module map](architecture/browser.md#module-map) and [import rules](architecture/browser.md#module-dependency-checks). Keep the allowed dependencies in [dependency-cruiser](../dependency-cruiser.config.mjs) and the [browser fixtures](../scripts/web-architecture-fixtures.mjs) in sync with the map. Use `import type` for types across lazy boundaries.
- Browser code in `apps/web/src`, including stories, cannot import Node built-ins or server libraries. Unit tests, Node test helpers in `apps/web/test/` and build/config files may use them. Production code cannot import tests, shared test helpers, stories, Vitest or Storybook.
- Code under `apps/*/src` and `packages/` cannot import `stockfish`. Follow the [worker packaging rules](reference/browser.md#browser-analysis-service) to copy the verified JS/WASM pair into the web build.
- `apps/api` may consume `packages/contracts`, `packages/chess`, and `packages/database`.
- Production modules in `apps/api/src` cannot import first-party test support from workspace `test/` or `src/test/` directories, root `test/` or `test-fixtures/`, or `*.test.*` files. Colocated tests and `apps/api/src/test/` helpers are excluded from this restriction.
- The architecture fixture runner and API tests may use test infrastructure, including database helpers.
- `packages/client` exposes the [frontend integration API](reference/frontend-integration.md). Production code uses Web APIs, `@neurochess/contracts` and Zod. The [Node consumer](../test-fixtures/client-node/consumer.ts) checks the public import without DOM types during `npm run typecheck`.
- `packages/contracts` and `packages/chess` are infrastructure-independent leaves.
- `packages/database` is server-only and does not depend on application code.
- Product packages expose explicit entrypoints; consumers must not deep-import their source files.

Use kebab-case filenames throughout `apps/web`, including React components and hooks (`move-list.tsx`, `use-theme.ts`). Keep exported React component names in PascalCase and hooks in camelCase. Colocate tests with the matching filename and a `.test.ts` suffix, and stories with a `.stories.tsx` suffix.

`npm run test:architecture` scans `apps`, `packages` and `scripts`, including external dependency edges without traversing dependency implementations. Fixtures exercise workspace boundaries, public entrypoints, client isolation, server and test dependencies, and static, dynamic and type-only imports between browser modules. In-memory ESLint examples check the first import in `main.tsx`, access to `createClient` and the read-only chess imports. Review emitted chunks, backend feature ownership and resource lifetimes separately.

## Chess domain development

The [domain and core contract boundary](architecture/games.md#deterministic-domain-and-core-contracts) remains independent of HTTP and persistence. The API consumes it through the shared game command service. Import only package entrypoints. `createGame()` starts in `configuring`; call `start()` before submitting canonical UCI. Snapshot and command results contain copied data. `restoreGame({ moves, lifecycle })` replays ordered UCI moves and validates the supplied lifecycle instead of accepting a cached FEN or PGN.

Focused checks require neither PostgreSQL nor provider credentials:

```text
npm exec vitest -- run packages/chess/test packages/contracts apps/api/src/game-contracts.test.ts
npm run test:architecture
```

Special-position fixtures live in `packages/chess/test`, outside the production TypeScript root and package exports. They exercise the internal adapter through the same aggregate used by public factories. Do not export a FEN constructor, import fixtures into production, or replace the normalized repetition key with the engine's built-in hash. The [draw tests](../packages/chess/test/draws.test.ts) cover pinned en passant, the 99-to-100 half-move boundary, counter resets on pawn moves and captures, and checkmate priority.

The [game persistence test](../apps/api/test/games.integration.test.ts) plays `g1f3 g8f6 f3g1 f6g8` from the standard position, restarts the API and repeats the cycle. The third occurrence of the initial position must end the game on ply eight. [Pause and Resume](../apps/api/test/lifecycle.integration.test.ts) must also preserve the full history.

## Verification

Use [focused checks](reference/testing.md#local-iteration) while iterating. Run the full configured baseline before handing off a change:

```text
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run verify` also checks formatting, documentation, OpenAPI and test discovery. Add or update behavior tests at the affected boundary. Follow the [integration setup](reference/testing.md#postgresql-integration-tests) for disposable PostgreSQL and the [fresh-install procedure](reference/testing.md#fresh-install-and-migration-acceptance) for clean checkout, migration, browser and smoke checks. The [testing reference](reference/testing.md) covers unit environments, CI and release evidence.

## Migrations

Edit the [Drizzle schema](../packages/database/src/schema), generate the forward migration and review both the SQL and journal metadata before applying or committing them. Never edit an applied migration, run schema push or create a second migration history. The API does not migrate on startup. The database unit suite checks for pending SQL against the latest snapshot, including whitespace changes to CHECK expressions.

```text
npm run db:generate -- --name <migration-name>
npm run db:check
npm run db:migrate
```

For Better Auth changes, first run `npm run auth:generate`. Its npm pre-script builds `@neurochess/contracts` before the generator loads the schema configuration. Generation needs no database connection. The generator includes the Arena-specific `account_provider_subject_unique` index and formats `packages/database/src/schema/auth.ts`. Review the diff before generating SQL. Do not run the auth library's migrate command.

Review upgrades to [Better Auth](../apps/api/package.json), its [Drizzle adapter](../packages/database/package.json) and the [auth generator](../package.json) together. Check the OAuth policy plugin's provider methods and server-controlled state against the versions in the [lockfile](../package-lock.json).

Follow the [migration compatibility reference](reference/migrations.md) and [upgrade tests](reference/testing.md#fresh-install-and-migration-acceptance).

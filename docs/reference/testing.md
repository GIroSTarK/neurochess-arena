# Testing and acceptance reference

Use the [development guide](../development.md#verification) for the required contribution baseline. This reference owns test-environment setup, focused browser suites, CI evidence and the physical-browser release matrix. See [release acceptance](#release-acceptance) for live checks.

| Task                                         | Start here                                                                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run focused logic or component checks        | [Local iteration](#local-iteration), [unit test environments](#unit-test-environments)                                                           |
| Check documentation and API examples         | [Documentation checks](#documentation-checks), [OpenAPI verification](#openapi-verification)                                                     |
| Verify a provider                            | [Adapters](providers.md#adapter-verification), [pricing](providers.md#ai-cost-estimates), [saved keys](#account-lifecycle-acceptance)            |
| Provision disposable data or verify upgrades | [PostgreSQL integration tests](#postgresql-integration-tests), [fresh-install and migration acceptance](#fresh-install-and-migration-acceptance) |
| Select a browser or prepare a release matrix | [Supported versions](#supported-browsers-and-version-policy), [physical browser checks](#physical-browser-release-matrix)                        |
| Run gameplay acceptance                      | [Focused suites](#running-acceptance), [browser installation](#browser-installation), [Windows browser server](#windows-browser-server)          |
| Inspect test failures or workflow results    | [Test server and artifacts](#test-server-and-artifacts), [CI workflows and evidence](#ci-workflows-and-evidence)                                 |
| Check account lifecycle coverage             | [Account acceptance](#account-lifecycle-acceptance)                                                                                              |

## Local iteration

Start with a single test, file or directory. For example:

```text
npm run test:unit -- packages/client/test/rooms.test.ts -t "without scheduling reconnect"
npm run test:watch -- packages/client
npm run test:changed
npm run test:changed -- origin/HEAD
npm exec -- vitest related --run packages/client/src/rooms.ts
```

Changed and related runs use Vitest's dependency graph. Select the affected suites explicitly for SQL, dynamic imports, build settings or browser-only behavior. For room changes, run `npm run test:integration -- apps/api/test/room-realtime.integration.test.ts` and then the relevant [browser checks](#running-acceptance). Follow the [Windows server instructions](#windows-browser-server) for the complete browser matrix.

Keep the [HTTP and WebSocket response examples](../../test/api-responses.ts) independent of the serializers. Run `npm run test:unit -- api-contract client-responses` to check [route error coverage and strict payload validation](../../test/api-contract.test.ts) and exercise the typed client.

Run `npm run test:integration -- client-contract game-capabilities headless-privacy` against [disposable PostgreSQL](#postgresql-integration-tests). Compare raw JSON responses and room frames with the values parsed by the current schemas. Defaults and projections can otherwise hide missing or extra fields. Keep assertions for authorization, privacy and command effects. Follow the [compatibility policy](http-api.md#compatibility-and-rollout) when changing a format.

Finish with the [full verification baseline](../development.md#verification). Use `npm run verify` to include formatting and documentation checks. Run the applicable browser, performance and recovery suites separately.

## Documentation checks

[`npm run docs:check`](../../scripts/check-docs.ts) runs offline as part of `npm run verify:static`.

- Local link targets, exact filename case, heading anchors and paths from the [documentation index](../README.md) to every guide.
- [ADR](../decisions/README.md) numbers, titles, dates, statuses, index entries and references.
- Root and workspace npm scripts against their package manifests. In current guides, use full test paths from the repository root in commands and prose, including `./`. Resolve `../` and Markdown links from the document.
- [API environment table](../development.md#environment-contract) coverage and [`.env.example`](../../.env.example) validation against the API schema. Leave `BETTER_AUTH_SECRET` empty. The check substitutes a temporary value in memory and never loads `.env`.
- [Pricing](providers.md#ai-cost-estimates) against the local catalogue, including dimensions, rates and source URLs. [Request budgets](runtime.md#request-and-socket-limits) match API policies by name.
- Playwright image and server versions against the lockfile. The [Stockfish manifest](../../vendor/stockfish/manifest.json) must match the API profile, web dependency and lockfile. Check every listed npm and vendored file for size and SHA-256. Verify [web packaging](browser.md#browser-analysis-service) separately.
- The TypeScript compiler API checks the [client examples](frontend-integration.md) together as one module without running them. Use `ts` or `typescript` fences. Diagnostics refer to the original Markdown lines.
- Inline `GET`, `POST`, `PUT`, `PATCH` and `DELETE` paths in the [API reference](http-api.md) against [route declarations and the auth allowlist](../../scripts/docs-reference.ts). Include the WebSocket upgrade alongside production HTTP operations. Probes and monitoring routes are optional. Review the extractor when registration patterns change.
- Both directions of the room WebSocket examples and the [AI walkthrough requests](../examples/ai-lifecycle.json), including IDs and revisions across alternative branches.

Review external links and the meaning of each destination separately. The checker validates examples without playing a game.

## OpenAPI verification

`npm run api:spec:check` regenerates the [client specification](http-api.md#private-openapi-document) without a listener, database, credentials or provider calls. It validates OpenAPI and local references, then compares the JSON digest with [the reviewed baseline](../../apps/api/openapi/openapi.sha256). This runs in `npm run verify:static`. CI uploads only `dist/openapi.json` as `client-openapi` for seven days in private repositories. Public repositories run the same checks without uploading the document.

Keep operation IDs stable and classify new routes in [the operation table](../../apps/api/openapi/operations.ts). For an intentional change, review the JSON diff against the previous build and check affected consumers under the [API rollout policy](http-api.md#compatibility-and-rollout). Then run `npm run api:spec -- --update` to refresh the digest. Keep the full JSON out of Git. Run `npm run test:unit -- openapi api-contract room-realtime` for route coverage, wire examples and WebSocket validators.

## Unit test environments

`npm run test:unit` runs API, package, build and frontend logic tests in Node.js without PostgreSQL. [ADR-0021](../decisions/0021-frontend-rewrite.md#stack) specifies Storybook and Vitest Browser Mode for components. See [test placement](../architecture/browser.md#localization-and-tests) and [Phase 6 availability](../roadmap.md#phase-6--frontend-redesign).

Vitest imports are explicit. The Node project incrementally builds shared packages
before the initial run and watch reruns so nested Vite builds and CLI subprocesses
can resolve production exports even on a fresh install. This build uses `--noCheck`
and stops the run if compilation fails. Run `npm run typecheck` for type diagnostics.
Root `test/*.test.ts` files join the Node project automatically. Unit tests exclude
`*.integration.test.ts`, which belongs only to the PostgreSQL configuration. During
static checks, `npm run test:discovery` compares the unit and integration
file lists against the source tree.

## PostgreSQL integration tests

Add `TEST_DATABASE_URL` from `.env.example` if updating an existing `.env`, then run:

```text
npm run infra:test:up
npm run verify
```

Tests require an explicit PostgreSQL URL. The [database guard](../../test/database.ts) accepts names matching `^[a-z0-9_]+_test$`, for example `arena_local_test`. Use at least one lowercase ASCII letter, digit or underscore before `_test`. The URL must omit the `options` parameter. They never fall back to `DATABASE_URL` or silently skip unavailable databases. Keep `TEST_DATABASE_URL` pointed only at a dedicated disposable database. [Global setup](../../test/integration-setup.ts) applies reviewed migrations twice per instance. Fixtures clean up only their own records. Concurrent scenarios use independent pools/API instances and rollback tests fail after an actual SQL insert.

The test Compose profile starts `postgres-test` on loopback port 5433 by default and two `postgres-test-shard` instances on dynamically assigned loopback ports. All three use tmpfs. Stop them with `npm run infra:test:down` to discard their data.

- Run `npm run test:integration -- apps/api/test/headless` to exercise the [frontend integration flows](frontend-integration.md) without a browser. The [client harness](../../apps/api/test/headless-client.ts) connects `@neurochess/client` to loopback Fastify listeners with independent cookie jars, real WebSockets and controlled providers. The suites cover both AI modes, rooms, lost replies, restarts, access loss and credential privacy. Use the browser suites below for the web app's scheduling, confirmation dialogs and actual browser storage.
- `npm test` invokes `npm run test:integration:all`. With the local Compose URL from `.env.example` (including a matching custom port), it discovers three distinct local bindings and runs three Vitest processes. A single configured database, custom connection details or unavailable local Docker discovery select one full serial run. A failed group fails the command.
- `npm run test:integration` always targets the configured database directly. Use this command for focused file and name filters, a serial comparison, or a single CI group such as `npm run test:integration -- --shard=1/3`. Unit tests and architecture checks run without PostgreSQL.
- Keep files serial inside each group. Some cases check database-wide state, other sessions or server-wide lock counts. Different schemas on one server cannot isolate those checks. Each CI group has its own PostgreSQL service. Run integration and browser suites sequentially on the same host because their lifecycle checks share ports.

Vitest assigns every discovered file once. [Integration shard weights](../../test/integration-shards.ts) estimate the most expensive files from serial timings. New files receive a default weight. If groups become uneven, compare the individual CI job durations and refresh the estimates from serial runs, keeping the same ordering inputs on every runner.

Run `npm run test:integration -- packages/database/test/migrations.integration.test.ts` to exercise the [current journal](migrations.md#schema-order) with the real Drizzle migrator. The suite verifies fresh installation, data preservation from each populated intermediate schema and repeatability. It derives the starting points from the [current baseline](migrations.md#supported-starting-points).

The migration, constraint and reconciliation suites need `CREATEDB` on the disposable PostgreSQL server (included in Compose and CI). They create and drop a unique database per case to isolate the public schema and migration journal. The [reconciliation tests](../../apps/api/test/reconcile.integration.test.ts) also use the [required isolated database name](../architecture/identity-and-credentials.md#reconciling-restored-data). Keep this privilege confined to the test environment.

### Backend benchmark

Run `npm run benchmark:backend` separately after `npm run infra:test:up`. Use a dedicated loopback `TEST_DATABASE_URL` without URL options. Keep other suites and servers stopped during measurement. The runner applies migrations, plays synthetic games with scripted providers, prints one JSON record per checkpoint and cleans up its own fixtures. See the [workload, measurements and comparison procedure](../../apps/api/test/benchmark/backend-baseline.md). This is a local comparison tool with no CI timing threshold.

Under the same conditions, run `npm run benchmark:sql` for [PostgreSQL execution plans](../../apps/api/test/benchmark/sql-plans.md). This requires `CREATEDB`. The runner migrates a fresh temporary database, loads synthetic data, prints JSON with timings, buffer usage and trigger costs, then drops the database.

## Browser tests

Include the [physical browser matrix](#physical-browser-release-matrix) in [release acceptance](#release-acceptance).

### Supported browsers and version policy

Release targets are the current stable Chrome, Edge and Firefox on vendor-supported
desktop Windows, macOS and Linux; current stable Safari on macOS and iOS; and current
stable Chrome on Android. Older releases, Firefox ESR and embedded/in-app browsers
are outside the declared matrix. Record exact OS and browser versions when performing
release checks; a new stable release must be rechecked before claiming support.

The automated baseline uses the exact `@playwright/test` version in `package-lock.json`
and its matching bundled browser revisions, installed with `npm exec playwright -- install`.
Update Playwright and all installed engines together, rerun the complete matrix, and
review failures before accepting the update. Bundled engines are reproducible compatibility
checks; they do not certify branded browsers or physical devices. See
[Playwright browser support](https://playwright.dev/docs/browsers).

| E2E project        | Engine/device             | Default viewport | Release coverage                          |
| ------------------ | ------------------------- | ---------------- | ----------------------------------------- |
| `chromium-desktop` | Desktop Chrome            | 1440×1080        | Full suite, including controller protocol |
| `chromium-mobile`  | Pixel 7 touch emulation   | 390×844          | Full suite with touch input               |
| `firefox-desktop`  | Desktop Firefox           | 1440×1080        | Full suite, including controller protocol |
| `webkit-desktop`   | Desktop Safari engine     | 1440×1080        | Full suite, including controller protocol |
| `webkit-mobile`    | iPhone 13 touch emulation | 390×844          | Full suite with touch input               |

Cover all three modes in each project. Include authentication, credential privacy,
room reconnection, private replay and export, real Stockfish JS/WASM, failure recovery
and incomplete usage or cost data. Check controller lease timing on desktop and touch
play on mobile. Use native keyboard input where WebKit lacks wheel events. Verify
physical swipes and scroll chaining on real devices.

Measure performance separately with the Chromium `desktop` and `mobile-touch`
projects in `playwright.performance.config.ts`. Follow the [measurement procedure](browser.md#performance-measurements)
for the CDP probes, workloads and reports.

### Physical browser release matrix

For each release candidate, perform and record these checks with exact device,
OS/browser version, revision, observed results and unresolved defects. Acceptance
status is tracked in the [roadmap](../roadmap.md#phase-6--frontend-redesign).

| System                      | Required release checks beyond emulation                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS Safari                | All modes, native clipboard/download, Secure sessions, sockets after background/restore, real worker loading, browser/OS zoom, VoiceOver                                                                      |
| Physical iPhone/iPad Safari | Portrait/landscape, safe areas, on-screen keyboard with sign-in/key entry, tap/promotion/dialogs, swipe and scroll chaining, clipboard/export, background/reconnect and analysis recovery, zoom and VoiceOver |
| Physical Android Chrome     | The same mobile journeys, on-screen keyboard/viewport resizing, downloads, background throttling and analysis recovery, zoom and TalkBack                                                                     |
| Desktop Chrome/Edge/Firefox | Current branded versions, real zoom and keyboard journeys, available NVDA/JAWS/Narrator checks on Windows                                                                                                     |

On each system use device diagnostics to measure memory before Stockfish loads,
during live analysis and replay backfill, and after leaving the game. Record the
tool, measurement scope, units and readings. Keep unavailable measurements pending.
[Chromium lab measurements](browser.md#responsive-layouts-and-performance-budgets)
cannot establish [actual device memory use](../architecture/analysis.md#engine-and-analysis-profile).

Use the [accessibility acceptance checklist](../interaction.md#accessibility-and-acceptance)
and [validation limits](../interaction.md#validation-limits). Mobile engine emulation and root-text
enlargement do not verify Safari/iOS hardware, OS zoom or virtual keyboards. Live OAuth,
SMTP and production TLS/proxy checks remain separate release gates.

### Running acceptance

Design each browser test from the [product rules](../product.md), [interaction contract](../interaction.md),
[Quiet design system](../design-system.md#quiet) and [browser architecture](../architecture/browser.md).
Decide what a user can do, which result must be visible, which requests are allowed and
how the user recovers from failure. Create the scenarios, locators and measurements
from scratch as each screen is built. Follow the [frontend instructions](../../apps/web/AGENTS.md).
Check [Phase 6 availability](../roadmap.md#phase-6--frontend-redesign) before installing browsers. Both suites require a web app and matching specs. An empty suite fails collection.

- Inspect collection with `npm run test:e2e -- --list`. For one project, run `npm run test:e2e -- --project=chromium-desktop --workers=1`.
- Run `npm run test:e2e` for the full matrix. Measure [production performance](browser.md#responsive-layouts-and-performance-budgets) separately. For a release candidate use the [ordered acceptance steps](#web-and-release-checks).

For independent room verification, run `npm run test:integration -- apps/api/test/room apps/api/test/participant-slots.integration.test.ts`.
Run the [adapter contracts and provider matrix](providers.md#adapter-verification) independently of the browser.

### Browser installation

On a clean Ubuntu 24.04 host, install the browser binaries and their [system dependencies](https://playwright.dev/docs/browsers#install-system-dependencies) together, as in CI.

```text
npm exec playwright -- install --with-deps chromium firefox webkit
```

With the system dependencies already present, use `npm exec playwright -- install chromium firefox webkit`. On Windows, follow the [Linux browser server procedure](#windows-browser-server) for the full matrix. The server must be connected for the E2E command. Run `npm run test:e2e` after [integration checks](#postgresql-integration-tests), or as part of the [fresh-install procedure](#fresh-install-and-migration-acceptance).

The acceptance and performance harnesses use HTTPS/WSS with the public, test-only
localhost certificate/key under `test/browser/certificates`. Playwright uses
`ignoreHTTPSErrors` only for this self-signed fixture; the lifecycle integration worker
adds that certificate to its own Node trust list and restores it afterwards. Nothing
is installed into the OS trust store. This preserves the real Secure/HttpOnly cookie
policy across engines, including WebKit, without asserting production certificate trust.
Never deploy these fixture keys. To replace an expired fixture, generate a new
self-signed localhost certificate with DNS `localhost` and loopback IP SANs and rerun
the entire matrix and lifecycle integration tests.

### Windows browser server

The required automated matrix runs on Ubuntu 24.04. The pinned Windows WebKit port
skips links during native Tab/Option-Tab traversal and exposes no `tabsToLinks`
setting; it cannot establish the complete keyboard journey. On Windows, use the
matching Linux browser server while keeping tests, services and output in the current
checkout. In a separate terminal, start:

```text
docker run --rm --init --ipc=host --name neurochess-playwright -p 127.0.0.1:39099:3000 -w /home/pwuser mcr.microsoft.com/playwright:v1.66.0-noble npx -y playwright@1.66.0 run-server --port 3000 --host 0.0.0.0 --unsafe
```

Then run from PowerShell:

```powershell
$env:PW_TEST_CONNECT_WS_ENDPOINT = 'ws://127.0.0.1:39099/'
$env:PW_TEST_CONNECT_EXPOSE_NETWORK = '<loopback>'
npm run test:e2e
Remove-Item Env:PW_TEST_CONNECT_WS_ENDPOINT
Remove-Item Env:PW_TEST_CONNECT_EXPOSE_NETWORK
```

Stop the temporary server with `docker stop neurochess-playwright`. Keep its published
port bound to loopback and use the same pinned Playwright version on both ends. The
`--unsafe` flag lets trusted local tests pass browser launch options. Use it only
for this disposable loopback server with trusted clients. Do not expose it to a shared
network or mount host credentials or the Docker socket into its container. The
loopback tunnel preserves localhost HTTPS origins and Secure cookie behavior. Read
downloads through streams so assertions also work with a remote browser. This uses
[Playwright's supported remote-server workflow](https://playwright.dev/docs/docker#remote-connection).
Real Safari keyboard preferences and OS behavior remain part of the physical release matrix.

### Test server and artifacts

The E2E and performance runners share the [test server](../../test/browser/server/main.ts)
and [origins](../../test/browser/environment.ts) in `test/browser/`. Keep new browser
scenarios in `test/e2e/` and production measurements in `test/performance/`.
For interactive use with the web app, run `node --conditions=development --import tsx test/browser/server/main.ts`
and open `https://localhost:5174/`. Stop this server before running Playwright.

Playwright global setup forks the actual Fastify guest/game services and Vite app at `https://localhost:3101` and `https://localhost:5174` and waits for IPC readiness. Both ports must be free because the suite refuses to reuse existing servers. The test entrypoint validates `TEST_DATABASE_URL` with the [integration database guard](#postgresql-integration-tests) before opening a connection or applying reviewed migrations. It never falls back to `DATABASE_URL`. Games use the real API and legal moves from the standard position. Use the [injected providers](../../test/browser/server/setup-providers.ts) with synthetic keys. Keep authorization, accepted moves and committed results under the real API.

Import `test` and `expect` from the [shared Playwright fixture](../../test/browser/fixtures/test.ts).
It sets a fresh UUID in the test-only `neurochess_test_client` cookie before the first request.
The default `page`, `context` and `request` share one cookie jar. Use `context.newPage()` for
another tab and `await newParticipant()` for an independent browser context. The fixture
preserves project device settings and closes its contexts after the test.
Check all pages for unexpected HTTP failures, console errors, crashes and unhandled
rejections. Scope expected failures to the affected action and page. Never forward
private browser diagnostics to logs or retain raw keys, tokens or invitation codes.
Check that workers terminate when their owner leaves the game.

Clean up each test's own guest data. The server tracks every guest it creates, including guests without games and additional browser contexts. Global teardown sends an IPC shutdown command and requires both cleanup acknowledgement and a zero process exit, including after failed tests. Cleanup attempts every server, scoped database deletion, and pool closure even if an earlier step fails. A shutdown timeout forces termination and fails the run; successful cleanup never depends on Windows signal support. Manual server runs retain `SIGINT`/`SIGTERM` shutdown handlers. `npm test` also checks this lifecycle against real child processes and the disposable database, so ports 3101 and 5174 must be free for integration tests too.

Both Playwright configurations capture screenshots on failure by default. Disable automatic failure capture for any scenario that can display raw credentials, reset tokens or invitation links or codes, even with synthetic data. Exclude sensitive content from failure context and logs too. When visual evidence is needed, mask or omit sensitive regions before capture. The optional `captureIllustration` helper saves screenshots only when `E2E_SCREENSHOTS=1`. Keep layout, accessibility and interaction assertions independent of screenshot capture.

Before enabling sensitive scenarios, force failures while distinctive synthetic values are visible. Verify that none appear in local artifacts or [CI uploads](#ci-workflows-and-evidence), including PNGs. Traces, HARs, and videos stay disabled to keep authentication and guest cookie headers out of recordings.

Each suite saves failure screenshots and failure context in its own directory under the OS temporary directory by default.

- [E2E](../../playwright.config.ts) uses `neurochess-playwright-results` and runs the list and duration reporters.
- [Performance](../../playwright.performance.config.ts) uses `neurochess-performance-results` and runs only the list reporter. The [measurement reports](browser.md#performance-measurements) also go in the configured output directory.

Only the E2E duration reporter writes `durations.json` in the output directory. It records the run status/start/duration and each attempt's project, source location, static test title, repeat/retry index, status and duration in milliseconds. Its field allowlist excludes errors, console output, steps, attachments and configuration metadata. Keep credentials and runtime values out of test titles. Collection-only runs do not replace duration evidence.

For task-specific runs, pass `--output=<absolute temporary directory>/playwright` after `npm run test:e2e --` or `npm run test:performance --` and redirect logs there. Retain evidence externally only when needed to continue across sessions and remove temporary output when finished.

### CI workflows and evidence

CI runs on Ubuntu 24.04 for pull requests and pushes to `master`. The workflow still requires the web jobs during the [redesign](../roadmap.md#phase-6--frontend-redesign). A local `verify` result covers only the contribution baseline. The `checks` job runs Compose and migration checks, `npm run verify:static`, unit and architecture tests, the build and `npm run smoke`. The `integration` matrix runs three independent PostgreSQL shards. The `e2e` matrix splits `chromium-desktop` and `chromium-mobile` into two shards each, while the independent `performance` matrix runs each project once without sharding. The final `verify` check runs even when a dependency fails, is cancelled, or is skipped, and passes only when all jobs succeed.

The separate Cross-browser E2E workflow runs `firefox-desktop` in three shards and both WebKit projects in four. To keep their runner minutes off ordinary changes, it runs weekly, on manual dispatch, and on pull requests that change `package-lock.json`, `playwright.config.ts` or either browser workflow, so dependency and Playwright updates exercise every engine on the pull request. Other Firefox/WebKit regressions can surface up to a week later; dispatch it for changes to focus, scrolling, clipboard, cookies, sockets or workers, and before a release. The run is advisory: it reports separately from `verify` and does not block merging, so check its result before merging a dependency or Playwright update.

Both workflows share the job definition in `.github/workflows/browser-e2e.yml`. Each browser job has its own runner, PostgreSQL service, shared-package build, matching engine installation, and one Playwright worker. Review shard counts and duration artifacts as new scenarios are added. All jobs retain a 15-minute timeout.

To reproduce an E2E shard, run `npm run test:e2e -- --project=firefox-desktop --shard=1/3 --workers=1`, substituting the project and shard as needed. Keep local shard, performance, and integration runs sequential because they share the test server ports.

Each E2E matrix job uses its own runner-temporary output directory including the project and shard. Completed browser runs upload `e2e-durations-<project>-shard-<shard>`. Failed runs also upload `e2e-failures-<project>-shard-<shard>` with only the duration report and any `**/test-failed-*.png` files. Apply the [capture restrictions](#test-server-and-artifacts) before the run. Both Playwright configurations reject `.only` in CI. Each successful performance job requires all four nonempty reports and retains `performance-<project>` with `measurements.json`, `long-replay.json`, `wasm-memory.json`, and `lifetimes.json`. All artifacts expire after seven days. Raw logs, failure-context files, downloads and authentication state are excluded from uploads.

Automated checks do not certify screen-reader behavior, physical devices or branded Safari/Edge installations. Consult the [current validation limits](../interaction.md#validation-limits) for remaining coverage gaps. Report each run in the change summary, PR, or CI; update that section only when a gap changes.

### Account lifecycle acceptance

Run `npm run test:integration -- <path>` from the repository root using a path from the table. Run [browser acceptance](#running-acceptance) separately.

The browser [account harness](../../test/browser/server/account-harness.ts) supplies isolated mailbox and OAuth routes, and derives the rate-limit identity from the test-client cookie. Contexts without a valid UUID share a fallback identity and can exhaust the three registrations per minute together. After draining email, teardown removes only tracked account IDs and associated games, sessions, recovery and OAuth records. It removes rate-limit keys by Better Auth’s normalized address and endpoint, preserving unrelated counters. Never identify teardown targets by submitted reset or sign-in email addresses.

SMTP unit tests use a loopback server to cover rejected recipients and required STARTTLS. OAuth integration tests exercise real API and database flows with an injected provider transport, including PKCE, state replay and provider binding. The browser test server uses a process-local encryption key and injected adapters. Verify real consent and delivery during [release acceptance](#release-acceptance).

For authenticated test preconditions, `createAccount(request)` in `test/browser/fixtures/accounts.ts` creates a unique verified account, signs in the supplied request context, and completes username onboarding. Pass the fixture’s `request` for the default participant or `participant.request` for an additional context. It returns the email, password, and username for subsequent browser actions. Exercise registration, recovery and cross-tab identity changes through the new interface.

| Contract                                                                                                                                    | Integration coverage                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verified registration, resend, password reset, session invalidation and safe callbacks                                                      | `apps/api/test/email-auth.integration.test.ts`, `apps/api/test/auth-password-race.integration.test.ts`, `apps/api/test/auth.integration.test.ts`                                                                                   |
| Google/GitHub admission, callback state, disabled linking and provider-token removal                                                        | `apps/api/test/oauth-auth.integration.test.ts`                                                                                                                                                                                     |
| Username uniqueness, common onboarding and safe removable avatars                                                                           | `apps/api/test/profiles.integration.test.ts`, `packages/database/test/profiles.integration.test.ts`                                                                                                                                |
| Both account AI modes, simultaneous sessions, one unfinished game across all modes, paused recovery, sign-out/expiry and private completion | `apps/api/test/account-games.integration.test.ts`, `apps/api/test/account-recovery.integration.test.ts`, `apps/api/test/account-session-fences.integration.test.ts`                                                                |
| Encrypted opt-in saving, independent seat sources, revocation, unavailable keys and secret redaction                                        | `apps/api/test/credentials.integration.test.ts`, `apps/api/test/saved-credential-operations.integration.test.ts`                                                                                                                   |
| Private completed/aborted history, replay and canonical PGN                                                                                 | `apps/api/test/history.integration.test.ts`                                                                                                                                                                                        |
| Scoped game/history deletion and atomic account deletion during in-flight work                                                              | `apps/api/test/history-deletion.integration.test.ts`, `apps/api/test/history-deletion-races.integration.test.ts`, `apps/api/test/account-deletion.integration.test.ts`, `apps/api/test/account-deletion-races.integration.test.ts` |
| Guest restrictions, identity separation and both guest AI modes                                                                             | `apps/api/test/account-games.integration.test.ts`, `apps/api/test/identity.integration.test.ts`, `apps/api/test/ai-human.integration.test.ts`, `apps/api/test/games.integration.test.ts`                                           |
| Fresh/repeated migrations and preservation of data within the current journal                                                               | `packages/database/test/migrations.integration.test.ts`                                                                                                                                                                            |

Verify cross-device behavior with independent sessions. Expiring one session must preserve access for the other. Require explicit credential recovery before continuing AI play and fresh authorization for private history and PGN.

### Fresh-install and migration acceptance

Use a clean checkout and a fresh [disposable PostgreSQL service](#postgresql-integration-tests). Never reset a development, shared or production database for this check. Keep the disposable services running through the last applicable check.

1. Follow the [quick start](../../README.md#quick-start) through `npm ci` and root `.env` preparation, including the random `BETTER_AUTH_SECRET`. Keep the example localhost origins (`BETTER_AUTH_URL`, `WEB_ORIGIN`, `VITE_API_BASE_URL`). Skip the development database and servers.
2. In this checkout only, copy the example `TEST_DATABASE_URL` value into `DATABASE_URL` as well. Check for shell overrides. Migrations and smoke use `DATABASE_URL`. Integration and browser tests use `TEST_DATABASE_URL`.
3. Stop local development, preview and manual test servers. Integration and browser harnesses share ports 3101 and 5174. Smoke needs 3001 and 5173.
4. Start the default test services. The query must return zero application tables, including any migration journal. Otherwise provision a fresh disposable instance before continuing.

```text
npm run infra:test:up
docker compose --profile test exec -T postgres-test psql -XAt -U neurochess -d neurochess_test -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')"
```

Apply the journal twice, check its metadata and run [verification](../development.md#verification). The [integration suites](#postgresql-integration-tests) also check data preservation from populated schemas.

```text
npm run db:migrate
npm run db:migrate
npm run db:check
npm run verify
```

#### Web and release checks

Check [web and test availability](../roadmap.md#phase-6--frontend-redesign). If the web build or required scenarios are missing, run the steps that are available, record the outstanding checks under [Phase 6 acceptance](../roadmap.md#phase-6-acceptance) and proceed to cleanup. A release candidate must pass every step.

1. Install the [browser engines and dependencies](#browser-installation). On Windows, connect to the [Linux browser server](#windows-browser-server) for E2E. Run `npm run test:e2e` once for all five projects. Disconnect the remote browser after the run.
2. For a release candidate, run `npm run test:performance` separately with the [Chromium lab profile](browser.md#responsive-layouts-and-performance-budgets). Record collection counts, project results and failures. After a fix, rerun the complete affected suite.
3. Build the web app as described in [web and test availability](../roadmap.md#phase-6--frontend-redesign), then run [`npm run smoke`](browser.md#hosting-and-build-checks). Leave `npm start` stopped. Smoke manages its own API and preview.

The local suites use injected email, OAuth and inference transports. See [CI workflows](#ci-workflows-and-evidence) for runner isolation and [release acceptance](#release-acceptance) for live checks.

#### Cleanup

After the last check, including on failure, stop any temporary browser server, run `npm run infra:test:down` and restore the development `DATABASE_URL` before reusing the checkout.

## Release acceptance

Verify all [eight MVP criteria](../product.md#mvp-acceptance-criteria) on one identified revision. Keep dated evidence, versions, results and outstanding issues in the private release record. Missing evidence blocks release.

- Complete [fresh installation and upgrade checks](#fresh-install-and-migration-acceptance), all required [CI jobs](#ci-workflows-and-evidence), [browser projects and performance checks](#web-and-release-checks), the [physical matrix](#physical-browser-release-matrix) and [accessibility checks](../interaction.md#accessibility-and-acceptance).
- Exercise all three modes, AI controls and explicit recovery, room reconnects, private history, replay, analysis and PGN export. Verify email delivery, reset, Google and GitHub consent, session revocation and account deletion with dedicated test accounts.
- The API checks [`GUEST_SESSION_TTL_SECONDS`](../development.md#environment-contract) at startup. Before deployment, verify that guest sessions expire [24 hours](../product.md#navigation-and-guest-access) after the last renewal. Block deployment on a mismatch.
- Obtain authorization, model selection and spending limits before any live provider calls. Check discovery and a legal turn for each provider within the approved budget, including retries. Keep credentials, prompts and responses out of evidence.
- Review dependency audits, [security and privacy](runtime.md), saved-key rotation and restoration safeguards. Verify [public files and matching sources](../licensing.md#release-procedure) anonymously and confirm that private settings and tests are excluded.
- Complete the [Phase 6 deployment milestone](../roadmap.md#production-deployment) and review unresolved defects with the owner before release.

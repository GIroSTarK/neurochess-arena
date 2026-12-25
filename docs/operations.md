# Production operations

[ADR-0020](decisions/0020-single-host-production-deployment.md) selects Oracle Always Free in Frankfurt with a $0 hosting budget. Check [build availability](roadmap.md#phase-6--frontend-redesign) before preparing images. This runbook describes the deployment requirements. It provides no evidence of live resources or services.

- **First installation** — [host prerequisites](#host-and-network), [secrets](#secrets-and-database-tls), [rollout](#artifacts-and-rollout), then [restricted acceptance and public opening](#first-installation-acceptance-and-public-opening).
- **Update** — [rollback compatibility](#application-rollback-compatibility) and [stop-first rollout](#artifacts-and-rollout). For data restoration or a replacement host, use [recovery](recovery.md).
- **Operation** — [monitoring and alerts](#operational-monitoring), [backups](#backups-and-recovery) and [offline key rotation](credential-rotation.md).

## Host and network

Select Frankfurt as the OCI tenancy home region before creating resources. Confirm available Always Free Ampere A1 capacity, use one Ubuntu 24.04 ARM64 VM within the account's 2 OCPU/12 GB allocation, and begin with a 50 GB boot volume. Keep total boot/block storage and backups inside the console's free allowance. If capacity is unavailable or the console quotes a charge, stop provisioning and revisit the choice; do not silently buy another shape. Idle instances may be reclaimed.

Install Docker Engine, Compose with support for `!override` (2.24.4 or newer), Git and OpenSSL. Restrict SSH to operator addresses. Permit outbound DNS, HTTPS for providers/OAuth and the chosen TLS SMTP port. Do not publish 3001, 5432 or Docker's control socket. Avoid an extra CDN/proxy until its trust boundary is reviewed.

The [backup](../deploy/recovery/neurochess-backup.service) and [monitoring](../deploy/monitoring/neurochess-monitor.service) units run from `/opt/neurochess` with `/usr/bin/node`. Put the reviewed release there and install the [project Node 24 baseline](development.md#local-setup) before the first backup. Check that the services can run Docker and the supported OCI CLI from their PATH. The backup service also needs [age and the public recipient](recovery.md#prepare-independent-secret-recovery). Keep the private identity on the recovery operator's machine.

**Restrict ingress before setting DNS or starting Caddy.** Allow TCP 443 only from trusted operator, test and monitoring probe addresses. Check all applicable OCI network security groups and subnet security lists for broader IPv4 **and** IPv6 rules. Apply matching host restrictions, keeping the OCI restrictions in place for Docker-published ports. Allow public TCP 80 for certificate challenges and HTTPS redirects only. The API has no host port and the database network is internal.

For a first installation, point `arena.<your-domain>` and `api.<your-domain>` at the VM on the same registrable domain once those restrictions hold. For a replacement host, defer DNS changes to [recovery cutover](recovery.md#restore-routing-backups-and-monitoring). Caddy issues public HTTPS certificates and persists them in its own volume. API startup validates exact HTTPS origins and same-site relationships, including private suffixes.

Caddy has a fixed address (`PROXY_IP`, default `172.30.0.2`) on `EDGE_SUBNET` (default `172.30.0.0/24`). Set `EDGE_DYNAMIC_RANGE` (default `172.30.0.128/25`) inside that subnet but excluding the fixed proxy IP, so API/migration or other containers started first cannot claim it. Choose all three values together on a non-overlapping subnet. Compose supplies that exact address as the API's required production `TRUSTED_PROXY_IP`. The API trusts only that direct socket peer, never a private subnet or a hop count alone. Caddy overwrites `X-Forwarded-For` with its connection's remote IP and removes `Forwarded`/`X-Real-IP`. A trusted peer must supply exactly one valid IP; missing, chained and scoped addresses are rejected. Other peers' forwarding assertions are ignored. Auth, HTTP limits and socket admission use the same normalized address. Keep the API port private and do not insert a CDN or another forwarding hop without revisiting this boundary.

## Request and socket limits

The API enforces these fixed 60-second windows in `apps/api/src/limits/policy.ts`. IP budgets are shared by clients behind NAT; verified identity budgets use the account UUID across sessions or the guest UUID, never supplied identity headers or cookie text. IPv4-mapped addresses normalize to IPv4 and IPv6 privacy addresses share a `/64` IP budget. Admission counts rejected/invalid attempts too, before body parsing and authentication. Identity limits run after cookie verification, before application reads, mutations and provider dispatch.

| Traffic                                                       | Per IP/minute | Per verified identity/minute | In-flight requests per API |
| ------------------------------------------------------------- | ------------: | ---------------------------: | -------------------------: |
| Guest bootstrap                                               |           120 |                            — |                         32 |
| Auth bridge (additional to existing endpoint limits)          |          3600 |                            — |                        128 |
| Provider discovery                                            |           120 |                           20 |                         32 |
| Game/room creation and creation-operation issuance            |           240 |                           30 |                         32 |
| Moves, AI turns, history deletion, invitation changes         |          6000 |                          600 |                         64 |
| AI controller and lifecycle/recovery commands                 |          4800 |                          240 |                         64 |
| Game, room, history, invocation, profile and credential reads |         12000 |                         1200 |                        128 |
| Credential and profile writes                                 |           240 |                           30 |                         32 |
| Analysis reads                                                |          4800 |                          600 |                         64 |
| Analysis uploads                                              |          9600 |                         2400 |                         64 |
| Invitation resolution                                         |            30 |                            — |                         32 |
| Invitation join                                               |           120 |                           30 |                         32 |
| Socket handshakes                                             |           240 |                           60 |  See connection caps below |
| Other requests, including public probes/unknown routes        |           120 |                            — |                         32 |

Each traffic category has independent IP and identity stores capped at 4096 entries each. Expired entries are reclaimed on admission; a full store rejects new identities until an entry expires, without evicting an active quota. Counter keys contain only normalized addresses/internal IDs and fixed categories. Request slots are released on response completion, timeout or connection closure. Loopback health/readiness probes and CORS preflight do not consume application budgets. All application counters and socket state are local to the one API process and reset on restart. Do not scale instances to bypass the policy; shared limiting would need a separate deployment decision.

The existing Better Auth endpoint limits remain database-backed and survive API restarts. The bridge also prunes counters older than the longest configured auth window before admitting work, at most once per minute, including requests from previously unseen addresses. Its finite endpoint allowlist, capped IP admission and expiry bound counter growth; pruning failure prevents new auth work. These controls do not define guest/game retention or delete account records.

Sockets allow 1,024 connections per API and 96 per IP budget, including pending authorization, with eight per verified identity after authorization. Only rate and capacity rejections return HTTP 429 with `Retry-After`. See the [WebSocket handshake outcomes](reference/http-api.md#private-room-websocket-protocol) and [browser reconnection policy](architecture/rooms.md#browser-room-reconnection).

Allow five seconds each for the handshake, initial subscription through synchronization and each delivery read, and one second for close completion. A socket accepts one subscription of at most 4 KiB, 32 fragments and 32 buffered input chunks. Additional data messages close it. The 1 MiB output buffer limit includes the next frame.

The server sends a ping after 15 seconds and again 15 seconds after each matching pong. It terminates peers that fail to echo the current probe within ten seconds. Incoming ping/pong traffic is capped at 60 frames per ten seconds. Automatic pong replies are disabled so floods cannot trigger unbounded responses. Floods close only that socket with policy code 1008.

Application rate and capacity rejections return `RATE_LIMITED` JSON, `no-store` and an integer `Retry-After` exposed through CORS. Use the remaining window or one second for occupied capacity. No provider call or game change occurs. Provider quota errors follow the separate [provider failure policy](product.md#failure-policy).

Browser transports share at most 64 endpoint cooldowns per identity lifetime or public page scope. They survive route-client recreation and clear on identity abort. A 429 starts the cooldown immediately. Read at most 4 KiB in 200 ms for a validated request ID, keeping the cooldown even if the body stalls. Follow the [client recovery rules](reference/frontend-integration.md#reconciliation-and-retries). Preserve pending command IDs even after an earlier lost acknowledgement.

Controller and recovery capacity is independent of reads, discovery and analysis. Regression tests cover eight-tab polling, shared NAT, analysis backfill and reconnect bursts. These limits apply within one API process and cannot guarantee protection against distributed denial of service.

## Browser and response security

Caddy's `deploy/Caddyfile` applies the production policy to static documents/assets and API responses, including missing assets and proxy failures. The API also applies its JSON policy before route-specific responses, including early admission failures and CORS preflight. All API/auth responses are `Cache-Control: no-store`; Caddy enforces this again after upstream headers. Do not add a cache/CDN in front of private responses. Static HTML contains no account data and revalidates; hashed assets remain immutable and versioned engine assets retain their existing cache lifetime. Static errors are `no-store`.

The web CSP defaults to no sources. Scripts, styles, fonts and workers load only from the web origin. `script-src` permits `wasm-unsafe-eval` for the pinned Stockfish worker, without JavaScript `unsafe-eval`, inline scripts, blob workers or remote scripts. API fetches use the exact `BETTER_AUTH_URL`; Caddy derives its matching WSS origin for private sockets. Build `VITE_API_BASE_URL` with that same origin. Images may use the web origin, HTTPS `googleusercontent.com` and its subdomains, or `avatars.githubusercontent.com`; the existing profile contract further validates provider URLs. Changing an origin, engine flavor or image provider requires a production browser rehearsal. [CSP WASM policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src#unsafe_webassembly_execution), [Caddy headers](https://caddyserver.com/docs/caddyfile/directives/header).

Both origins send `nosniff`, deny framing, forbid base-URL changes, and use `Referrer-Policy: no-referrer`. Permissions Policy disables camera, microphone, geolocation, payment and USB; it leaves invitation clipboard functionality available. HTTPS responses send one year of HSTS for the current hostname, without preload or `includeSubDomains` commitments for other hosts. `Cross-Origin-Opener-Policy: same-origin` isolates openers; the application uses full-page OAuth navigation. Resources use `Cross-Origin-Resource-Policy: same-origin` on the web and `same-site` on the API. There is no COEP requirement: the accepted single-threaded engine needs no SharedArrayBuffer, and provider avatars need not opt into embedding. [Opener policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy).

Caddy access/error-request logs and automatic API request logs remain disabled. API diagnostics use fixed events, allowlisted error names/codes and process-local request IDs; they omit request headers/bodies and redact private fields and game paths. Invitation fragments are consumed in page memory, and callbacks redirect only to token-free app URLs. Do not enable raw request logging or CSP reporting endpoints that collect private document URLs. The rehearsal checks callback/invitation canaries against both services' logs and checks referrers during avatar and OAuth navigation.

Browser startup configures Zod's `jitless` mode before constructing schemas, avoiding its JavaScript-evaluation probe under CSP. The production rehearsal requires normal page/worker activity to produce no policy violations and checks blocked inline scripts, external images and connections. Avatar images and Google/GitHub consent pages are intercepted fixtures; auth initiation, state cookies and cancellation redirects use the compiled API. This verifies browser policy compatibility, not live consent or successful external token exchange.

## Dependency and asset review

Run `npm audit --omit=dev` and `npm audit` against the release lockfile; required CI runs both and fails on any reported advisory or registry failure. For each finding, inspect the affected installed version, production/build/test use, attacker-controlled inputs and actual reachable behavior. Apply a targeted stable fix, then rerun the relevant tests and both audits. Never use blanket force upgrades. An exception requires a documented bounded exposure, remediation owner and follow-up date in the reviewed change; it must not silently lower the CI threshold. A clean advisory audit does not establish that all code or container/OS packages are vulnerability-free. The operator also owns supported base images and host patching.

A release web build must generate `THIRD-PARTY-NOTICES.md` from Vite's bundled dependency inventory, including font copyright and SIL OFL text. Link it from the license page named in JavaScript banners. Follow the [source distribution policy](licensing.md#website-source-offer) for application sources, GPL text, supplemental notices and footer links, and the [engine packaging requirements](reference/browser.md#browser-analysis-service) for the versioned engine directory.

Build tests must reject leaked private-environment canaries, Sandbox and test modules. In rehearsal, verify served notices, engine hashes and unavailable test/Sandbox routes. Verify anonymous access to [all required downloads](licensing.md#release-procedure) on the public origin before release.

## Secrets and database TLS

Use an operator-only directory outside Git, for example `/etc/neurochess`, protected with mode 0700. Store recoverable auth/encryption/SMTP/OAuth secrets in OCI Vault or equivalent deployment secret storage, separate from PostgreSQL. Materialize them on the host only for the container runtime. Never print resolved Compose configuration, environment values, mail bodies or database dumps to CI logs.

For a new installation only, run the following as the operator in a protected shell. Existing installations must preserve database passwords and auth/encryption keys.

```sh
umask 077
mkdir -p /etc/neurochess/secrets
openssl rand -hex 32 > /etc/neurochess/secrets/postgres-admin-password
openssl rand -hex 32 > /etc/neurochess/secrets/postgres-app-password
openssl req -x509 -newkey rsa:3072 -nodes -days 365 \
  -subj /CN=postgres -addext subjectAltName=DNS:postgres \
  -addext basicConstraints=critical,CA:TRUE \
  -keyout /etc/neurochess/secrets/postgres-key.pem \
  -out /etc/neurochess/secrets/postgres-cert.pem
chmod 644 /etc/neurochess/secrets/postgres-cert.pem
```

The public certificate must be readable by the unprivileged API container. Keep its private key and passwords mode 0600. Compose secrets use read-only file mounts, not an encrypted secret manager. The database entrypoint copies its server key with the PostgreSQL user's ownership; clients trust only the mounted public certificate and verify the `postgres` hostname. Remote non-TLS connections are rejected. PostgreSQL's admin role is available only through local container administration; the application role owns its schema without superuser privileges.

Prepare `/etc/neurochess/api.env` with mode 0600. Supply actual values through the secret store/editor; placeholders below are not runnable credentials:

```dotenv
DATABASE_URL=postgresql://neurochess:APP_PASSWORD@postgres:5432/neurochess?sslmode=verify-full&sslrootcert=/run/secrets/postgres-cert
BETTER_AUTH_SECRET=RANDOM_STABLE_AUTH_SECRET_AT_LEAST_32_CHARACTERS
CREDENTIAL_ENCRYPTION_KEY_ID=provider-keys-v1
CREDENTIAL_ENCRYPTION_KEY=BASE64_OF_32_RANDOM_BYTES
AUTH_EMAIL_TRANSPORT=smtp
AUTH_EMAIL_FROM=accounts@YOUR_DOMAIN
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURITY=starttls
SMTP_USER=YOUR_SMTP_LOGIN
SMTP_PASSWORD=YOUR_SMTP_KEY
GOOGLE_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET=YOUR_GOOGLE_CLIENT_SECRET
GITHUB_CLIENT_ID=YOUR_GITHUB_CLIENT_ID
GITHUB_CLIENT_SECRET=YOUR_GITHUB_CLIENT_SECRET
LOG_LEVEL=info
```

Replace `APP_PASSWORD` with the exact generated application password. Generate each auth/encryption secret independently; never derive it from a database password. Omit both OAuth variables to disable a provider in an isolated rehearsal, but both providers and saved-key storage are required for MVP release acceptance. Follow the existing [OAuth console setup](development.md#oauth-clients): callbacks are `https://api.<your-domain>/api/auth/callback/google` and `https://api.<your-domain>/api/auth/callback/github`. Verify the SMTP sender domain and use the SMTP credential. Never disable TLS verification.

Before the PostgreSQL certificate expires, schedule a maintenance stop, replace the certificate/key together, remount the public certificate for API/migration clients, and restart PostgreSQL followed by the API. Preserve passwords and database data. Back up recoverable application secrets independently; certificate generation is not an encryption-key rotation procedure.

## Artifacts and rollout

Use a clean, reviewed release checkout. The Docker build ignores local environments, tests, credentials and prior build output; npm installs from the lockfile. It validates the public API URL before generating web assets, rejecting HTTP and credential-bearing URLs. The [Dockerfile](../deploy/Dockerfile) pins the Node and npm versions and base manifest digests. Its API runs as an unprivileged user with production dependencies and compiled code. Caddy serves the web artifact directly; `npm start` and Vite preview remain local tools.

The API dependency stage narrows its copied manifests to the API, chess, contracts and database workspaces and removes their development requirements before `npm ci --omit=dev --omit=optional --ignore-scripts`. This prevents optional peers from pulling build/test/browser tools into the runtime. The committed manifests and lockfile remain unchanged; required runtime integrations must be explicit dependencies. Preserve workspace-local `node_modules` when copying the installed tree. The deployment rehearsal checks for leaked tooling and imports the compiled API and its runtime dependencies before starting services.

Copy `deploy/.env.example` to `/etc/neurochess/deploy.env` and set real origins, external file paths and unique immutable release image tags. In the release checkout, build both images with the same API origin that Compose uses:

```sh
RELEASE=$(git rev-parse HEAD)
docker build -f deploy/Dockerfile --target api \
  --build-arg VITE_API_BASE_URL=https://api.YOUR_DOMAIN -t neurochess-api:$RELEASE .
docker build -f deploy/Dockerfile --target web \
  --build-arg VITE_API_BASE_URL=https://api.YOUR_DOMAIN -t neurochess-web:$RELEASE .
```

Build natively on ARM64 or use `docker buildx build --platform linux/arm64 --load` when preparing Oracle images elsewhere. Never transfer an AMD64-only image to the A1 host. Preserve the candidate API/web pair with its image IDs and architecture. For updates to a public release, also preserve the [verified rollback pair](#application-rollback-compatibility). Retain a verified `docker image save` archive outside the VM, or immutable registry digests accessible to the recovery operator without that VM; test loading/pulling them on the recovery host. Image IDs alone cannot recover a lost image. Image publication is not part of the build commands or CI. Keep the matching release checkout, Compose files, source archive, engine inputs and notices recoverable with these artifacts. Public source/notice verification follows the [licensing policy](licensing.md).

Before the first public installation, check that the [Compose project](../deploy/compose.yml) will start with fresh volumes and its own secrets. Compose can reuse `postgres-data` from a test deployment even after its containers are gone. If the project name is already in use, choose a separate project and keep the test volumes isolated.

Keep the project name and secret directory stable across updates to that installation. Set the desired image tags in the external deployment environment and use the configuration from the matching checkout. Run the following stages in order. Stop at any failure.

After [promoting a recovered volume](recovery.md#promote-the-recovered-volume), append `-f deploy/recovery/promote.override.yml` after `-f deploy/compose.yml` on every Compose command below. Preserve the selected `RECOVERED_VOLUME`, recovered database URL and backup target together. The base configuration alone targets the original production volume.

**1. Validate the deployment configuration.** On first installation confirm the [ingress restrictions](#host-and-network) and prepare [independent secret recovery](recovery.md#prepare-independent-secret-recovery). Keep HTTPS restricted until [public opening](#first-installation-acceptance-and-public-opening).

```sh
docker compose --env-file /etc/neurochess/deploy.env -f deploy/compose.yml config --quiet
```

**2. For an existing installation, drain the API and protect the current database.** For a first installation with no existing data or API, skip only this stage. A missing container on an existing deployment needs investigation.

```sh
docker compose --env-file /etc/neurochess/deploy.env -f deploy/compose.yml stop api
docker inspect neurochess-api --format '{{.State.Running}} {{.State.ExitCode}}'
```

Require `false 0` for the previous API and confirm no other writer is active. Use the recorded container name if different. Keep the current PostgreSQL container running. Confirm the [backup configuration](recovery.md#configure-and-run-backups) targets that container and its live database, including any adopted recovery volume. Check the bucket budget and let any running backup finish.

```sh
node scripts/recovery/run.ts backup /etc/neurochess/backup.json
```

Require a successful exit and a fresh `success` record in the configured backup status file with `startedAt` and `completedAt` corresponding to this run. The job verifies encrypted upload and readback. [Identify the verified backup](recovery.md#identify-a-verified-backup) and record its matching secret versions privately. If verification fails, keep writers stopped and resolve it before migration. Never use an earlier success timestamp as proof of this run.

**3. Start or update PostgreSQL and migrate.** Use an empty database for the first public installation. Before migrating an existing database, check the [schema and data origin](reference/migrations.md#supported-starting-points).

```sh
docker compose --env-file /etc/neurochess/deploy.env -f deploy/compose.yml up -d --wait postgres
docker compose --env-file /etc/neurochess/deploy.env -f deploy/compose.yml run --rm migrate
```

**4. Before starting the API on first installation**, [configure and run the backup service](recovery.md#configure-and-run-backups) against the migrated database. Require a successful encrypted upload and readback through the installed unit, [identify the backup](recovery.md#identify-a-verified-backup), record the matching secret versions and confirm both daily timer events. Stop here on any missing evidence.

**5. Start the API and Caddy.** On first installation recheck the restricted source list before running these commands. Caddy immediately serves the application and proxies requests to the API.

```sh
docker compose --env-file /etc/neurochess/deploy.env -f deploy/compose.yml up -d --wait api
docker compose --env-file /etc/neurochess/deploy.env -f deploy/compose.yml up -d web
```

For first installation, proceed to [acceptance and public opening](#first-installation-acceptance-and-public-opening). Keep restrictions in place throughout validation and any repairs.

The API rejects new requests when closing, closes room sockets, waits for in-flight HTTP/SMTP and database work, and exits. It has a 210-second shutdown deadline; Compose permits 220 seconds. This covers the [AI turn deadline](architecture/games.md#ai-turns) plus cleanup. Unexpected termination retains the existing explicit AI recovery and room resynchronization semantics. Do not use `up` as a substitute for the stop/inspect/migrate sequence or run two Compose projects against the same database.

Migrations run through the compiled CLI in the exact API image, outside normal startup. They are repeatable, forward-only and must finish before the API opens. Review the candidate's complete migration journal, SQL and populated-schema evidence, including the compatibility restrictions in the [migration reference](reference/migrations.md). Migration errors are fixed messages rather than raw connection exceptions.

If migration or startup fails, keep the API stopped. Require [application rollback compatibility](#application-rollback-compatibility) before switching the API/web pair. Use the same stop/inspect sequence and preserved secrets. If the gate fails, fix forward or follow [isolated recovery](recovery.md#restore-into-isolation) when data restoration is necessary. Do not reverse SQL migrations, discard saved samples, overwrite a populated volume or restore over a running service. Reserve `docker compose down --volumes` for disposable rehearsals.

### Application rollback compatibility

For the first public release, leave `DEPLOY_ROLLBACK_API_IMAGE` unset. Test builds are ineligible for rollback. If validation fails, keep ingress restricted, fix forward and repeat acceptance. Use [isolated recovery](recovery.md#restore-into-isolation) if the data needs restoration.

Before updating a public release, verify that the fallback pair supports the candidate's migrated schema, canonical browser routes and **every registered analysis profile**. Compare both releases' `apps/api/src/analysis/profiles.ts` and [immutable manifests](architecture/analysis.md#engine-and-analysis-profile), including ranks, hashes and bounds. An older binary missing a profile cannot serve its private samples even if SQL is unchanged. If the pair fails these checks, fix forward or qualify a different pair.

Confirm that the fallback API and host collector can exchange the [private operations snapshot](#operational-monitoring). Verify that the fallback also preserves [account deletion safeguards](reference/http-api.md#account-deletion) and [authorization before each provider dispatch](architecture/providers.md#ai-provider-boundary). Retain a compatible [reconciliation tool](recovery.md#operator-reconciliation) with the deployment artifacts. A successful analysis read alone cannot qualify an earlier build for public service.

When testing a fallback pair, set `DEPLOY_ROLLBACK_API_IMAGE` to the reviewed, distinct local API image for the [deployment rehearsal](#probes-and-acceptance). Require the synthetic owner's current-profile sample to survive restart, rollback and return to the candidate. At each step `GET /games/:gameId/analysis` must return the same private row, including profile, score and recording time, and deny the guest opponent. The rehearsal switches only the API and checks that both images return a valid monitoring snapshot with a ready database to the rehearsal collector. Separately check the matching fallback web build against that API in isolation, including private replay. If the releases use different profiles, check [convergence on the higher-ranked sample](architecture/analysis.md#private-persistence-and-replacement) without repeat uploads. Record both image identities and results before relying on this pair.

### First installation acceptance and public opening

1. From outside the allowlist, verify both names resolve correctly and TCP 443 is blocked on every advertised IPv4/IPv6 address. Confirm ordinary HTTP requests redirect to HTTPS without serving the app or API. If access is wider than intended, stop `web` immediately and correct ingress before retrying.
2. From allowed sources, check trusted HTTPS on both origins, `/health`, `/ready` and anonymous access to the matching source and notices. [Activate monitoring](#install-and-activate-monitoring) and verify fresh backup evidence, metric ingestion, heartbeat, firing, recovery and delivery to the owner.
3. Complete the full [release checklist](#release-checklist) while restricted, including live browser, OAuth, SMTP, provider and socket checks with authorized test identities and an isolated restore. Leave public access closed until the release owner approves the evidence.
4. **Open public TCP 443** in the OCI and host rules for the intended address families. Preserve all other restrictions. From an independent public client recheck both HTTPS origins, probes and source downloads. Confirm monitoring stays healthy. On failure restore the restricted rules immediately, stop `web` if isolation is uncertain and investigate before reopening.

## Probes and acceptance

`/health` establishes process liveness; `/ready` checks PostgreSQL and returns 503 when unavailable. Pool acquisition/connect and readiness query waits are each bounded at five seconds. Caddy preserves private JSON responses and WebSocket upgrades on the API origin. It serves deep-link SPA documents on the web origin, returns 404 for missing assets even with an HTML Accept header, uses immutable caching for hashed application assets, and serves engine JS/WASM/source/notices without fallback. HTML revalidates on navigation.

The API accepts at most 1 MiB globally, with existing narrower route limits. Inbound requests have a 30-second receipt timeout; idle connections have a 210-second timeout and HTTP keep-alive is five seconds. Caddy has a ten-second header timeout and a 210-second upstream response-header timeout, retaining the longer AI operation budget. Request limits and browser policies are specified above. Docker log rotation is bounded; the operational policy follows below.

Run local proof with Docker, OpenSSL and all three Playwright browsers installed:

```text
npm run build:deployment:test
npm run test:deployment
```

The rehearsal creates its own project, generated TLS/secrets, PostgreSQL volume and TLS mailbox, and removes them afterward. It exercises real compiled services, static routing/MIME/cache rules, SMTP registration, secure sessions, private rooms and sockets through Caddy, worker/WASM loading in Chromium/Firefox/WebKit, populated migrations, private analysis, graceful restart and database failure/recovery. With `DEPLOY_ROLLBACK_API_IMAGE` set, the [rollback rehearsal](#application-rollback-compatibility) also exercises the previous API and return to the candidate. Its local browser certificate exception and mailbox are test-only mounts. No outbound mail or inference is required. CI repeats the current-image rehearsal on AMD64 and ARM64 without publishing images or private artifacts.

Before public release, complete the [MVP release acceptance](#mvp-release-acceptance) below. Local fixtures do not establish live-service or physical-device readiness.

For Google OAuth branding, publish `/privacy.html` and `/terms.html` with the
same web release, then verify that both return their document text without
authentication or JavaScript and that homepage links reach them. Use their full
HTTPS URLs on the public web origin in Google Console, not `licensing.html` or
an SPA fallback. Confirm the operator/contact address, hosting/email providers,
and retention statements match the live deployment before publishing. The public
pages must be generated from the [static legal copy](reference/browser.md#static-legal-pages).
Editing the copy alone neither deploys the site nor completes Google's branding verification.

## MVP release acceptance

Use this checklist for one identified release candidate. The [eight product criteria](product.md#mvp-acceptance-criteria) are the exit condition. The [Phase 5 rehearsal](roadmap.md#phase-5--analysis-polish-and-release-hardening) cannot qualify a new candidate. Any pending required check blocks release, even when local tests pass. Keep dated results, commands, exact revision, dirty-diff identity (if any), OS/Node/npm/browser versions, image IDs and evidence links in the reviewed change or private release record, not this runbook. After a candidate changes, rerun affected checks; before approval, establish evidence for the final immutable revision and images.

### Evidence map

Collect automated evidence for each product criterion from the release candidate. Use the [browser matrix](reference/testing.md#running-acceptance) and the API integration suites in `apps/api/test/`. Record any missing coverage as a release blocker.

| Product criterion                                      | Automated evidence to inspect                                                                                                                                                                | Additional release evidence                                                                                                                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Three end-to-end game modes                         | Browser play and recovery in all three modes, API `ai-human.integration.test.ts`, `room-commands.integration.test.ts`                                                                        | All three modes on the [physical browser matrix](reference/testing.md#physical-browser-release-matrix), including mobile/background recovery.                                       |
| 2. Four providers discover models and play legal turns | API `provider-matrix.integration.test.ts`, provider-specific integration suites and `providers/*.test.ts` exercise real adapters with injected HTTP responses                                | Explicitly authorized bounded discovery/legal-turn checks for OpenAI, Anthropic, Google and OpenRouter, recording actual model IDs and safe outcomes.                               |
| 3. Independent AI seats and live controls              | Independent seat setup, live controls and telemetry in the browser, API `ai-controller.integration.test.ts`, `ai-failure-policy.integration.test.ts`                                         | Usable seat configuration, pause/resume/step/speed/stop and explicit recovery on target devices.                                                                                    |
| 4. Account, room and private-history lifecycle         | Browser identity, admission, privacy and reconnect checks, API session/deletion/race suites                                                                                                  | Real Google/GitHub consent and callbacks, email verification/reset inbox delivery, and selected-host sessions, invitations and reconnects.                                          |
| 5. Saved replay, analysis, telemetry and PGN           | Browser replay, private samples, cost reporting and export, API analysis/deletion/cost suites, production worker/MIME/hash checks                                                            | Public worker/source/notices availability, native clipboard/download, real-device analysis recovery and the deployed application source/license download.                           |
| 6. Session-only and saved-key security                 | Browser key lifetime and storage checks, API `credentials.integration.test.ts`, `saved-credential-operations.integration.test.ts`; production bundle/redaction and encrypted recovery checks | Review deployed secret storage, opt-in encryption, independent key recovery, private logs and Secure cookies against [ADR-0004](decisions/0004-bring-your-own-key-security.md).     |
| 7. Critical automated coverage                         | `npm run verify`, `npm run db:check`, the complete `npm run test:e2e` matrix, performance, smoke, deployment and recovery commands below                                                     | All required CI checks green for the candidate; final advisory/security review, with unresolved blockers recorded.                                                                  |
| 8. Coherent accessible UI without release blockers     | Keyboard and touch play, focus, responsive layout, axe, rendered-contrast assertions and production performance budgets                                                                      | Actual reader speech, browser/OS zoom, mobile keyboards, safe areas and physical-device performance; resolve blockers in the [validation limits](interaction.md#validation-limits). |

### Release checklist

- [ ] Run [fresh-install acceptance](reference/testing.md#fresh-install-and-migration-acceptance) from a clean candidate checkout on disposable infrastructure. Verify empty, populated and repeated migration paths, including the deployment rehearsal after inserting application records.
- [ ] Review the [web and release results](reference/testing.md#web-and-release-checks) from that run for all five E2E projects, performance and smoke. The scheduled Firefox/WebKit cadence does not waive the full candidate matrix.
- [ ] Run `npm run build:deployment:test`, `npm run test:deployment` and `npm run test:recovery`. For updates to a public release, also complete the [application rollback gate](#application-rollback-compatibility) with a reviewed prior release. Inspect the stop/drain/migrate/restart procedure and single API owner, recovery promotion and subsequent encrypted backup. Record AMD64/ARM64 evidence for the actual target; local AMD64 fixtures do not establish Oracle ARM64 capacity or the production-size two-hour recovery target. Follow [recovery reconciliation](recovery.md#reconcile-and-validate-before-reopening) before reopening restored data.
- [ ] Run `npm audit --omit=dev` and `npm audit` against the final lockfile, review reachable findings and resolve release blockers. Review supported host/base images, production secret configuration, exact origins/TLS and private response/log policies. Verify the [GPL-3.0-only distribution policy](licensing.md): publish the intended source revision and confirm anonymous access to the deployed application source archive, license, dependency/font notices and exact engine source/network/notices. Preserve the corresponding materials for every distributed release.
- [ ] Complete every row of the [physical browser release matrix](reference/testing.md#physical-browser-release-matrix) and the [accessibility checklist](interaction.md#accessibility-and-acceptance). Record exact device/OS/browser/reader versions and observed speech through authentication, setup/key recovery, board/promotion, rooms, dialogs, graph/table selection, history and export. Exercise real zoom, mobile-keyboard viewport changes, rotation/safe areas, swipe/scroll and background/restore. Record unavailable systems as pending, never as emulation passes.
- [ ] On the selected live host, verify public certificate trust, same-site Secure/HttpOnly cookies, proxy identity/limits, private response policy, Google and GitHub consent/callbacks, SMTP verification/reset inbox delivery, public worker/WASM loading and private WebSocket reconnect after a controlled API restart. Check with dedicated test identities in an approved maintenance window. Confirm the configured client, audience, scopes and exact redirects at `/auth/sign-in`. Include private GitHub email, cancellation, expired consent state, same-email conflicts, session lookup and sign-out. Fixtures and self-signed local TLS cannot establish this gate.
- [ ] Obtain explicit authorization, credentials, selected model IDs, discovery and inference request caps, and a maximum spend for each live provider. Follow the [single-turn procedure](#single-turn-provider-check) and record only the provider, model, date, legality and normalized usage or error classification. Never retain keys, headers, cookies, raw payloads or credential-bearing artifacts.
- [ ] Activate [private monitoring](#operational-monitoring) and verify OCI ingestion, owner notification delivery, firing/recovery and collector-absence alerts. Verify live backup bucket IAM/readback, twice-daily scheduling, seven-day expiry, room for 16 copies of the latest encrypted backup under the 8 GiB cap, retrieval from the independent secret store, deletion/revocation reconciliation, and an isolated restore of representative data within the agreed 24-hour RPO/two-hour RTO. Confirm a successful backup after promotion. A local storage fixture or generated alarm definition does not close these gates.
- [ ] Rehearse the reviewed [offline credential-key rotation procedure](credential-rotation.md) on an isolated populated copy: writer stop, authenticated re-encryption, interruption/failure recovery, complete verification and a compatible application restart. Verify both pre-rotation and post-rotation backups using their independently retained key versions. Record the owner-approved procedure and evidence; routine backup restoration does not establish rotation readiness.
- [ ] Review every criterion and unresolved defect with the release owner. Record outstanding checks and blockers against this candidate. Approve the candidate only after all required evidence passes.

### Single-turn provider check

Use a dedicated identity and the [HTTP walkthrough](reference/http-api.md#ai-lifecycle-walkthrough) without the automatic browser match controller. Check the agreed caps **before** starting. Allow for a discovery operation during setup and another inside the turn, including all possible catalog pages for the [chosen adapter](reference/providers.md) within the [catalog limits](architecture/providers.md#ai-provider-boundary), and up to three inference requests for this single command under the [failure policy](product.md#failure-policy). Use externally enforced limits where needed. If the authorized request or spend ceiling cannot be guaranteed, leave the check pending.

1. Discover the chosen model and create an AI-versus-human game with AI White and human Black. In the [`createAiHumanGame` example](examples/ai-lifecycle.json), swap the entire `seats.white` and `seats.black` objects before sending `POST /games` so the AI moves first. Acquire the controller and maintain heartbeats.
2. Submit exactly one `activeTurn`. The server owns invalid-output retries. Do not send a human move or another turn, including after a provider pause, timeout or lost response.
3. Inspect the authoritative snapshot and safe invocation details. Verify that the accepted White move was legal in the initial position. If the result is uncertain, synchronize and recover paused without continuing. Stop heartbeats and explicitly close the unfinished test game after the check.

Run this only for the approved providers and credentials. Default automated tests use fixtures.

## Backups and recovery

Use the [recovery runbook](recovery.md) for encrypted backups, independent secret recovery, post-snapshot reconciliation and cutover. Its [isolated drill](recovery.md#repeatable-acceptance) verifies populated restores. Both same-host and replacement-host procedures must preserve [guest expiry and shared-room retention](product.md#shared-room-retention).

## Operational monitoring

The private `controllerSweepFailures` counter increments once per AI controller sweep with any failed game or database error. The collector reports the interval delta between consecutive valid samples. Investigate persistent failures even if other games continue to pause.

The deployment owner responds to alerts and maintains the OCI Notifications subscription. The application records fixed numeric counters for HTTP outcomes/latency, analysis persistence, normalized provider failures and room synchronization/connection churn. It samples database readiness/pool waits, RSS and event-loop utilization. Startup, listening, readiness transitions and stopping have fixed structured events. Provider authentication/quota failures, invalid model output, cancellation and HTTP client rejections are separate from infrastructure failures. There are no model, account, game, invitation, IP or URL dimensions and no prompts, commentary, positions or raw exceptions in monitoring payloads. A telemetry failure cannot change a game result or trigger inference retries.

`GET /internal/operations` returns the validated aggregate snapshot only to a direct loopback peer without `Origin`, `Forwarded`, `X-Real-IP` or any `X-Forwarded-*` header. Caddy and other container/network peers receive 404, even with forged loopback forwarding. The collector uses `docker exec` to read that endpoint; no extra port or public dashboard is exposed. The process retains a fixed set of counters/gauges, with reset detection across restarts. Public health/readiness checks do not inflate server-error counters. Mean latency covers completed operations; slow-request counts exclude discovery/AI turns. Room synchronization failures include reconnect attempts, without tracking a person's reconnect history.

The API returns a single [protocol 1 snapshot](../packages/contracts/src/operations.ts) as `application/json`. The collector treats an unsupported protocol, a missing required field or an invalid measurement as an unavailable API. It discards unrecognized fields before retention or export. Deploy the API and collector from the same release, including on rollback. Restart `neurochess-monitor` after updating its scripts and verify a fresh heartbeat and a valid sample.

| Timing prefix        | One observation covers                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gameRestore`        | Replaying an authorized game's UCI history in the chess engine, excluding SQL and snapshot projection                                                                                                                               |
| `aiTurn`             | One successfully reserved execution from command entry through outcome or recovery, including discovery and invalid-output retries                                                                                                  |
| `providerRequest`    | One dispatched HTTP request through body receipt or failure, counting catalog pages separately and excluding authorization and JSON parsing                                                                                         |
| `databaseLock`       | One completed identity, game or shared-room lock operation in the game repository, including SQL round trips and the guest validity read. Use the [benchmark](../apps/api/test/benchmark/backend-baseline.md) to isolate contention |
| `roomReconciliation` | One periodic socket refresh through queuing its revision frame, including access checks and any required snapshot                                                                                                                   |

Compare matching workloads across release windows using the private dashboard's interval `Count`, `MeanMs` and `P95Ms` for each prefix. Timers overlap. The collector subtracts cumulative histograms on consecutive scrapes and uses only the new process's observations after a restart. The p95 is the upper bound of the nearest-rank bucket. Bounds double from 0.25 to 262144 ms. Overflow has no p95 estimate and idle intervals have no latency estimates.

`smtpPending` counts unfinished sends at scrape time and `smtpFailures` counts failed deliveries in the interval. Short bursts can finish between scrapes. Check sustained growth against SMTP availability and shutdown drain time. `eventLoopDelayMaxMs` is the largest sampled interval since the last scrape, including the 10 ms sampling period. It is unavailable until the first observation.

`scripts/monitoring/run.ts` is a Node 24 host collector using built-ins only. Every minute it samples the API, checks the configured web/API HTTPS origins with normal certificate verification, reads filesystem capacity and bounded backup status, then publishes one atomic batch to the Frankfurt OCI ingestion endpoint using the OCI CLI and instance-principal authentication. To fit [OCI's 50-stream limit](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/monitoring/metric-data/post.html), the five timing series export only `P95Ms`. Only `service=arena` is exported as a dimension. Subprocess output is capped at 32 KiB with a 20-second deadline. The collector discards stderr, skips overlapping collections and keeps no queue, replay or disk spool. Export errors produce fixed state transitions, and a separate cloud heartbeat absence alarm detects a stopped collector, VM or broken export path. [OCI custom metrics](https://docs.oracle.com/en-us/iaas/Content/Monitoring/Tasks/publishingcustommetrics.htm).

The private dashboard and `status.json` retain only the latest snapshot in `/var/lib/neurochess-monitor`, mode 0600 in a 0700 directory. Read the dashboard locally over trusted SSH file transfer; do not serve it from Caddy. Its timestamp is stale after 90 seconds.

The first sample, the first sample after an unavailable scrape, gaps longer than 90 seconds and counter decreases without a detected restart establish a new baseline. The collector omits unavailable measurements from JSON and OCI and labels them unavailable on the dashboard. An interval without completed requests has no mean latency. Restarting the collector resets in-memory alerts and the last accepted backup status.

Docker retains three 10 MiB log files per service. The collector's separate journal namespace is limited to 30 MiB on disk/10 MiB at runtime and seven days. OCI retains metric definitions and alarm history for 90 days, with query resolution limits; there is no application export archive. Restrict metric/dashboard/topic access to operators and expire delivered alert mail under the operator's mailbox policy. [OCI storage limits](https://docs.oracle.com/en-us/iaas/Content/Monitoring/Concepts/monitoringoverview.htm#storage), [journal retention](https://www.freedesktop.org/software/systemd/man/252/journald.conf.html).

| Alert                             | Local trigger                                                                                             | First response                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| API unavailable                   | Internal scrape or public web/API HTTPS unavailable for 2 minutes                                         | Check Caddy/TLS, container exit status, rollout and liveness; preserve one API owner.                     |
| Database unavailable              | API reachable but database probe fails for 2 minutes                                                      | Check PostgreSQL health, TLS expiry, disk and pool waits; preserve volumes and secrets.                   |
| Server failures                   | At least 5 HTTP 5xx per collection for 2 minutes                                                          | Compare readiness and fixed error codes. Require [rollback checks](#application-rollback-compatibility).  |
| Resource pressure                 | RSS ≥900 MiB, event-loop utilization ≥90%, pool waiters, disk ≥85% or ≥900 room connections for 5 minutes | Inspect resource usage, stop nonessential work and investigate capacity; do not add another socket owner. |
| Provider failures                 | At least 3 timeouts/unavailable outcomes per collection for 2 minutes                                     | Check provider status/egress; leave user-directed paused retry intact.                                    |
| Room recovery failures            | At least 5 failures/timeouts or 30 disconnects per collection for 2 minutes                               | Check database/API availability, proxy upgrades and connection pressure; clients resynchronize.           |
| Analysis failures / slow requests | At least 5 analysis 5xx for 2 minutes / 10 non-provider requests over 2 seconds for 5 minutes             | Inspect database waits and resource pressure; preserve independent chess/retry behavior.                  |
| Backup failed / stale / unknown   | Failed job / successful snapshot older than 24 hours / missing or invalid evidence or missing cadence     | Inspect the backup job/destination or complete the backup setup; preserve the last good copy.             |
| Monitoring absent                 | Cloud receives no heartbeat for 5 minutes                                                                 | Check VM, collector, IAM/OCI ingestion and notification delivery independently of application health.     |

The local evaluator requires consecutive observations, emits one firing/resolved transition and preserves an already-firing incident across a sampling gap. OCI applies an additional one-minute trigger delay to local alert gauges, repeats firing notifications hourly and sends recovery notifications. The absence query uses the maximum 72-hour detection period; an OCI `RESET` after that period is **not recovery**. Confirm a fresh heartbeat and service probes before closing an incident. [OCI absence semantics](https://docs.oracle.com/en-us/iaas/Content/Monitoring/Tasks/create-alarm-absence.htm).

### Install and activate monitoring

Check the [shared host prerequisites](#host-and-network). The collector needs Docker administration to run the fixed scrape command; its service is therefore operator/root-owned. Its read-only filesystem protections do not turn Docker access into an unprivileged sandbox. It receives no application secrets or database credentials.

In OCI, create a dynamic group containing only this VM and grant `use metrics` in the selected compartment, restricted to `target.metrics.namespace='neurochess_ops'`. Give the human operator metric-read, alarm-management and Notifications-topic permissions; do not grant the VM alarm-management privileges. Create a private Notifications topic and confirm the deployment owner's subscription. Verify actual free quotas before activation; publishing/notification delivery is a live operator action. [Metric access example](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/transitioning-to-hpc-plugin.htm#required-policies-for-rdma-gpu-monitoring).

Copy `deploy/monitoring/config.example.json` to `/etc/neurochess/monitor.json`, mode 0600. Set the real compartment/topic OCIDs, container name, exact HTTPS origins and paths. For the root compartment, use the tenancy OCID (`ocid1.tenancy.oc1..…`); a child compartment uses `ocid1.compartment.oc1..…`.

Set `backupMaxAgeSeconds` to 86400. Both timestamps in the [backup status file](recovery.md#backup-evidence) must be valid UTC dates and times ending in `Z`, with whole seconds or three fractional digits. The collector checks completion against the time it reads the result and measures age from snapshot start. It can reread an identical status. A replacement must advance both timestamps. Missing, invalid, future-dated or regressing evidence triggers `BackupUnknown` and leaves active backup alerts open. This interface does not by itself schedule a backup or establish recoverability.

Prepare local alarm definitions and install the service:

```sh
node scripts/monitoring/run.ts configure /etc/neurochess/monitor.json
install -m 0644 deploy/monitoring/journald.conf /etc/systemd/journald@neurochess-monitor.conf
install -m 0644 deploy/monitoring/neurochess-monitor.service /etc/systemd/system/neurochess-monitor.service
systemctl daemon-reload
systemctl enable --now neurochess-monitor
journalctl --namespace=neurochess-monitor -u neurochess-monitor --since '10 minutes ago'
```

The configure command writes twelve fixed alarm JSON files beside the dashboard, without contacting OCI. Review them and create each once with the operator's OCI identity, for example `oci monitoring alarm create --from-json file:///var/lib/neurochess-monitor/ApiUnavailable.json`. Record the returned alarm IDs in protected deployment configuration and use `oci monitoring alarm update --alarm-id ... --from-json ... --force` for later policy updates, omitting create-only compartment fields; do not create duplicate alarms. Never use the VM identity to administer notifications.

For cloud history, configure a private OCI Console dashboard in Frankfurt with namespace `neurochess_ops`, dimension `service=arena`, one-minute refresh and a one-hour range. Use Monitoring widgets for availability (`apiAvailable`, `edgeAvailable`, `databaseReady`, `Heartbeat`, minimum), failures (`serverFailures`, `providerFailures`, `roomFailures`, `analysisFailures`, maximum), resources (`rssBytes`, `eventLoopUtilization`, `poolWaiting`, `diskUsedPercent`, maximum), and backup evidence (`backupFailure`, `backupStale`, `backupUnknown`, maximum). Add separate widgets for the desired metrics; each name comes from the tested collector. No log/search widget is needed. [OCI widget setup](https://docs.oracle.com/en-us/iaas/Content/Dashboards/Tasks/widgetmanagement.htm).

Before release, verify ingestion, dashboard visibility and actual firing and recovery delivery to the owner's subscription, including separate `BackupFailure` and `BackupStale` notifications. Stop the collector long enough to trigger the absence alarm, then restart and confirm a new heartbeat; check mail delivery as well as OCI alarm state. Repeat API/database interruption and recovery in isolation, never against live games without a maintenance window. Unit/integration drills cover all alert conditions, backup evidence, redaction and export failures; the production rehearsal exercises compiled provider deadlines, real PostgreSQL stop/recovery and API restart with three browser engines. Local policy clocks are accelerated for those assertions; no local fixture proves OCI delivery, live host monitoring or backup restoration.

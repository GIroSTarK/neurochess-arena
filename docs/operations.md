# Production operations

[ADR-0020](decisions/0020-single-host-production-deployment.md) places a single API and WebSocket owner, PostgreSQL and Caddy on one Frankfurt VM. Budget $0 for hosting. Check [Phase 6 build availability](roadmap.md#phase-6--frontend-redesign) before preparing a release. Keep live evidence in the private release record.

| Task                                              | Procedure                                                                                                                                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First installation                                | [Host](#host-and-network) → [secrets](#secrets-and-database-tls) → [build and rollout](#artifacts-and-rollout) → [restricted acceptance](#first-installation-acceptance-and-public-opening)                     |
| Update or roll back                               | [Check compatibility](#application-rollback-compatibility) → [planned maintenance](#planned-maintenance) → [deploy the pair](#deploy-the-release-pair)                                                          |
| Renew database TLS or rotate saved-key encryption | [Certificate renewal](#renew-the-postgresql-certificate) or [offline rotation](credential-rotation.md)                                                                                                          |
| Restore data or replace a host                    | [Isolated recovery](recovery.md#restore-into-isolation)                                                                                                                                                         |
| Operate and verify                                | [Probes](#probes-and-acceptance) · [release checklist](#release-checklist) · [backups](#backups-and-recovery) · [alerts](#operational-monitoring) · [limits](reference/production.md#request-and-socket-limits) |

## Host and network

- **Capacity.** Select Frankfurt as OCI home region. Confirm free Ampere A1 capacity for Ubuntu 24.04 ARM64 within the 2 OCPU/12 GB allocation. Start with a 50 GB boot volume. Check actual free storage and backup allowances. Stop if capacity is unavailable or any resource incurs charges. Idle instances may be reclaimed.
- **Tools.** Install Docker Engine, Compose 2.24.4+ with `!override`, Git and OpenSSL. Place the reviewed checkout at `/opt/neurochess` and [Node 24](development.md#local-setup) at `/usr/bin/node`. The [backup](../deploy/recovery/neurochess-backup.service) and [monitor](../deploy/monitoring/neurochess-monitor.service) units need Docker and OCI CLI on their PATH. Install [age and its public recipient](recovery.md#prepare-independent-secret-recovery) for backup.
- **Ingress.** Before DNS or Caddy, restrict TCP 443 to operator, test and monitoring sources. Check IPv4 and IPv6 across OCI security groups, subnet lists and host rules. Keep OCI restrictions in place for Docker-published ports. Allow public TCP 80 only for certificate challenges and HTTPS redirects. Limit SSH to operators. Never publish 3001, 5432 or the Docker socket.
- **Origins.** Allow outbound DNS, HTTPS and the chosen TLS SMTP port. Use two HTTPS hosts on the same registrable domain, for example `arena.example.com` and `api.example.com`. API validation includes private suffixes. Point both at the VM only after restricting ingress. For replacement use [recovery cutover](recovery.md#restore-routing-backups-and-monitoring). Caddy retains public certificates in its own volume.

### Proxy trust

Choose a non-overlapping `EDGE_SUBNET` (default `172.30.0.0/24`). Keep Caddy's `PROXY_IP` (`172.30.0.2`) inside it and outside `EDGE_DYNAMIC_RANGE` (`172.30.0.128/25`). Compose passes the fixed IP as `TRUSTED_PROXY_IP`.

Only that direct peer may supply the client IP. Caddy overwrites `X-Forwarded-For` with its remote IP and removes `Forwarded` and `X-Real-IP`. Reject missing, chained or scoped addresses from the trusted peer. Ignore other peers' assertions. Auth, HTTP and socket limits share the normalized address. Review this boundary before adding a CDN or proxy.

## Secrets and database TLS

Create `/etc/neurochess` outside Git and images. Keep it operator-only (0700). Use OCI Vault or equivalent deployment storage separate from PostgreSQL. Prepare [independent recovery](recovery.md#prepare-independent-secret-recovery) before activation. Disable tracing and terminal recording. Never print resolved Compose configuration, private environment values, mail bodies or dumps.

### New database only

For a first installation set `db_secrets=/etc/neurochess/secrets`. For an [isolated restore](recovery.md#allocate-a-fresh-recovery-project) set `db_secrets="$recovery_dir/secrets"` instead. Use a fresh directory. Never run this block to renew a certificate or update existing credentials.

```sh
set -eu
umask 077
mkdir "${db_secrets:?Choose a fresh secrets directory}"
openssl rand -hex 32 > "$db_secrets/postgres-admin-password"
openssl rand -hex 32 > "$db_secrets/postgres-app-password"
```

### Certificate pair

Set `cert_dir="$db_secrets"` for a new database. For [renewal](#renew-the-postgresql-certificate) use a fresh, private staging directory.

```sh
test ! -e "${cert_dir:?}/postgres-key.pem"
test ! -e "$cert_dir/postgres-cert.pem"
openssl req -x509 -newkey rsa:3072 -nodes -days 365 \
  -subj /CN=postgres -addext subjectAltName=DNS:postgres \
  -addext basicConstraints=critical,CA:TRUE \
  -keyout "$cert_dir/postgres-key.pem" -out "$cert_dir/postgres-cert.pem"
chmod 600 "$cert_dir/postgres-key.pem"
chmod 644 "$cert_dir/postgres-cert.pem"
```

The [entrypoint](../deploy/postgres-entrypoint.sh) copies the key for PostgreSQL. Keep passwords and private keys at 0600. The unprivileged API and migrator need the public certificate readable to verify `postgres`. Compose mounts files read-only. It provides no encrypted secret store. Reject remote non-TLS connections, keep admin access local and use the non-superuser schema owner for the app.

### API environment

Prepare `/etc/neurochess/api.env` (0600) through the protected editor or secret store. Replace every placeholder. Use the exact application password and independently generated auth and encryption secrets. After promotion retain the [recovered database name and paths](recovery.md#promote-the-recovered-volume).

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

Use the verified SMTP sender domain and SMTP credential. Keep TLS verification enabled. Configure [Google and GitHub callbacks](development.md#oauth-clients) on the exact API origin. Only isolated rehearsals may omit a provider's variable pair. MVP release requires both providers and saved-key storage.

## Artifacts and rollout

Build the API and web pair from a clean reviewed checkout. The [Dockerfile](../deploy/Dockerfile) pins tool versions and base digests. It rejects insecure or credential-bearing public API origins. Caddy serves the static artifact directly. Keep Vite preview and `npm start` local.

Copy [the deployment template](../deploy/.env.example) to `/etc/neurochess/deploy.env` on first install. Set immutable image tags, origins and absolute external paths. Preserve project name and secret directory across updates. For a custom project set `COMPOSE_PROJECT_NAME` there. Build against the exact `BETTER_AUTH_URL` used at runtime.

```sh
RELEASE=$(git rev-parse HEAD)
docker build -f deploy/Dockerfile --target api \
  --build-arg VITE_API_BASE_URL=https://api.YOUR_DOMAIN -t neurochess-api:$RELEASE .
docker build -f deploy/Dockerfile --target web \
  --build-arg VITE_API_BASE_URL=https://api.YOUR_DOMAIN -t neurochess-web:$RELEASE .
```

Build on ARM64 or use `docker buildx build --platform linux/arm64 --load` elsewhere for the A1 host. Record both image IDs and architecture. Keep a verified `docker image save` archive or immutable registry digests accessible without the VM. Test retrieval on the recovery host. Preserve the release checkout, Compose files, [distribution materials](licensing.md) and any [qualified rollback pair](#application-rollback-compatibility). CI does not publish these images.

### Production Compose

Run the following from `/opt/neurochess` in a protected operator shell on the intended Docker host. Define these functions in each new shell, including during recovery and rotation. Use literal values in `deploy.env`. Keep deployment variables out of the shell environment because [shell values take precedence](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/).

Set `production_volume` to the **exact volume name in the independent inventory**. For a first install confirm that the project and volumes are unused, including by rehearsals. The default assignment is `production_volume=neurochess_postgres-data`. For a custom project use its own `<project>_postgres-data`. After [promotion](recovery.md#promote-the-recovered-volume) use the adopted name. A missing or mismatched selection stops the command.

```sh
set -eu
umask 077

production_compose() (
  unset COMPOSE_PROJECT_NAME RECOVERED_VOLUME API_ENV_FILE SECRETS_DIR
  unset API_IMAGE WEB_IMAGE WEB_ORIGIN BETTER_AUTH_URL PROXY_IP EDGE_SUBNET EDGE_DYNAMIC_RANGE
  env_file=/etc/neurochess/deploy.env
  mode=$(node --input-type=module - "$env_file" "${production_volume:?Check the volume inventory}" <<'JS'
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const [, , file, expected] = process.argv;
const { COMPOSE_PROJECT_NAME: project = 'neurochess', RECOVERED_VOLUME: adopted } =
  parseEnv(readFileSync(file, 'utf8'));
if (!project || (adopted ?? project + '_postgres-data') !== expected) process.exit(1);
console.log(adopted ? 'recovered' : 'original');
JS
  ) || exit 1
  case "$mode" in
    original) ;;
    recovered) set -- -f deploy/recovery/promote.override.yml "$@" ;;
    *) exit 1 ;;
  esac
  docker compose --env-file "$env_file" -f deploy/compose.yml "$@"
)

mounted_volume() {
  docker inspect --type container --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Name}}{{end}}{{end}}' "$1"
}

check_production_mount() {
  pg_container=$(production_compose ps -aq postgres) || return 1
  test -n "$pg_container" && test "$(mounted_volume "$pg_container")" = "$production_volume"
}
```

Use `production_compose` for **every** [production Compose](../deploy/compose.yml) command. Keep `RECOVERED_VOLUME`, API database name and backup target together. Check the [promotion override](../deploy/recovery/promote.override.yml) whenever the inventory identifies an adopted volume. Run `production_compose config --quiet` before changing services. Stop on errors, unexpected mounts or incomplete inventory. Never run two API owners or delete production volumes.

### Planned maintenance

Use this sequence for existing installations. For first install proceed to [deploy the pair](#deploy-the-release-pair). For an incident follow [old-owner fencing](recovery.md#fence-the-previous-production-owner) instead.

Schedule the outage and notify the owner about expected probe and collector gaps. Restrict HTTPS to [trusted sources](#host-and-network). Verify the current deployment, running API and [backup target and capacity](recovery.md#backup-capacity) for all manual copies. Wait for any running migrations to finish and disconnect ad hoc clients.

#### Pause scheduled jobs

In the [production shell](#production-compose), disable the timer and collector so they stay stopped across reboots. Let any active backup finish.

```sh
production_compose config --quiet
check_production_mount
systemctl disable --now neurochess-backup.timer neurochess-monitor.service
systemctl show neurochess-backup.service -p LoadState -p ActiveState
```

Require `LoadState=loaded` and `ActiveState=inactive`. If activating or running, wait and check again. Investigate failure. Also check for manual jobs. Never interrupt an active dump or remove its lock for planned work.

#### Stop writers

Stop Caddy and drain the API. During [recovery](recovery.md#fence-the-previous-production-owner), check an already stopped API without restarting it. Require a clean exit and leave PostgreSQL running without other writers.

```sh
test "$(systemctl show neurochess-backup.service -p ActiveState --value)" = inactive
api_container=$(production_compose ps -aq api)
test -n "$api_container"
production_compose stop web api
test "$(docker inspect --format '{{.State.Running}} {{.State.ExitCode}}' "$api_container")" = 'false 0'
```

The API closes sockets, rejects new requests and drains HTTP, SMTP and database work. Its 210-second deadline fits within the 220-second Compose grace period and covers [AI turn cleanup](architecture/games.md#ai-turns).

#### Backup before a planned change

Run and [identify a fresh backup](recovery.md#manual-backup). Record the matching secret versions. On failure keep writers stopped. Continue only with the selected operation.

| Operation                     | Next step                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| Update or compatible rollback | [Deploy the release pair](#deploy-the-release-pair)                                  |
| PostgreSQL certificate        | [Renew the certificate](#renew-the-postgresql-certificate)                           |
| Credential encryption key     | [Prepare the new pair](credential-rotation.md#stop-writers-and-prepare-the-new-pair) |

### Deploy the release pair

For a public update, qualify [rollback](#application-rollback-compatibility) before the outage. Complete [planned maintenance](#planned-maintenance) on the current deployment before switching checkouts. Set both `API_IMAGE` and `WEB_IMAGE` in `deploy.env` to the reviewed pair. On first installation keep ingress restricted, start with a fresh volume and prepare independent secret recovery.

Review [migration compatibility](reference/migrations.md#supported-starting-points), the journal, SQL and populated-schema evidence. Use the compiled migrator from the selected API image. Validate the actual data mount before starting a new PostgreSQL container. Preserve it with [`--no-recreate`](https://docs.docker.com/reference/cli/docker/compose/up/).

```sh
production_compose config --quiet
production_compose create postgres
check_production_mount
production_compose up -d --no-recreate --wait postgres
production_compose run --rm --no-deps migrate
```

**First installation only.** Before starting the API, [install and verify the backup job](recovery.md#configure-and-run-backups) against the migrated database. Record its object and secret versions and verify both daily timer events.

Follow [service startup](#service-startup). On a failed migration or startup, keep ingress restricted and stop any candidate API. Preserve the database, backups and secrets. Use the [rollback gate](#application-rollback-compatibility), fix forward or choose [isolated recovery](recovery.md#restore-into-isolation). Never reverse SQL, discard private samples or overwrite a populated volume.

### Renew the PostgreSQL certificate

Before expiry, complete [planned maintenance](#planned-maintenance). Keep recoverable copies of the existing pair. Generate a [new certificate pair](#certificate-pair) in a private staging directory. Stop PostgreSQL before installing both files in the selected `SECRETS_DIR`. Preserve the database passwords, data and application secrets.

```sh
production_compose stop postgres
```

Install the certificate and key with the documented names and permissions. [Recreate PostgreSQL](https://docs.docker.com/reference/cli/docker/compose/create/) to remount the files, then [recreate the API](#service-startup) with the new public certificate. Verify the migrator uses the same trust file before its next run.

```sh
production_compose create --force-recreate postgres
check_production_mount
production_compose up -d --no-recreate --wait postgres
```

### Service startup

Check the selected database, journal and secrets. Keep Caddy stopped and PostgreSQL healthy. [Recreate the API](https://docs.docker.com/reference/cli/docker/compose/up/) so it receives the selected environment and trust file. A restart alone can retain old settings.

```sh
check_production_mount
production_compose up -d --no-deps --force-recreate --wait api
```

Require readiness. **For key rotation or reversal**, complete the [post-switch backup](credential-rotation.md#switch-configuration-and-reopen) before starting Caddy. **For recovery**, return to [routing and backup restoration](recovery.md#restore-routing-backups-and-monitoring) without starting Caddy here. Otherwise [reopen after maintenance](#reopen-after-maintenance).

### Reopen after maintenance

Recheck HTTPS ingress restrictions before starting Caddy. For a new installation continue with [first installation acceptance](#first-installation-acceptance-and-public-opening) instead of restarting existing units.

```sh
production_compose up -d web
```

For planned work, use the collector from the selected release. Reactivate the installed units and check for a timer catch-up.

```sh
systemctl enable --now neurochess-monitor.service neurochess-backup.timer
systemctl is-active neurochess-monitor.service
systemctl is-active neurochess-backup.timer
systemctl list-timers neurochess-backup.timer
```

Verify both units, fresh backup evidence, the collector heartbeat and database readiness. Check [both origins](#probes-and-acceptance), the matching web release, private room reconnect and explicit AI recovery. Finish operation-specific checks and applicable [release acceptance](#mvp-release-acceptance) before restoring public ingress. If a check fails, keep access restricted and stop affected writers before repair.

### Application rollback compatibility

For the first public release leave `DEPLOY_ROLLBACK_API_IMAGE` unset. A test deployment cannot serve as fallback. Keep ingress restricted on failure, fix forward and repeat acceptance.

Before updating a public release, qualify a distinct API/web pair against the **candidate's migrated database** and the current secrets.

1. Check schema compatibility, canonical routes and every [registered profile](architecture/analysis.md#engine-and-analysis-profile). Compare both `apps/api/src/analysis/profiles.ts` files and immutable manifests including ranks, hashes and bounds. Missing profiles can break private reads even without SQL changes.
2. Check [account deletion safeguards](reference/http-api.md#account-deletion), [saved-key authorization before dispatch](architecture/identity-and-credentials.md#saved-credential) and [collector compatibility](#operational-monitoring). Keep a matching [reconciliation tool](recovery.md#operator-reconciliation).
3. Set `DEPLOY_ROLLBACK_API_IMAGE` to the reviewed local fallback for [rehearsal](#probes-and-acceptance). After restart, rollback and return to the candidate, require `GET /games/:gameId/analysis` to preserve the owner's sample, profile, score and recording time and deny the guest opponent. Both APIs must produce valid operations snapshots with a ready database.
4. The rehearsal switches only the API. Test the matching web build and private replay separately in isolation. For differing profiles, verify [higher-rank convergence](architecture/analysis.md#private-persistence-and-replacement) without repeat uploads. Record both image identities and results.

Use a qualified pair only. For a rollback after reopening, repeat [planned maintenance](#planned-maintenance). If rollout failed while still offline, keep the verified backup and inspect the failed candidate before switching. Never start overlapping writers.

### First installation acceptance and public opening

1. Outside the allowlist, verify DNS and blocked 443 on every advertised IPv4/IPv6 address. Ordinary HTTP must redirect to HTTPS without serving the app or API. If exposed, stop `web` immediately and repair ingress.
2. From allowed sources verify both origins, public certificate trust, probes, anonymous source and notices. [Install monitoring](#install-and-activate-monitoring) and verify notifications and fresh backup evidence.
3. Complete [release acceptance](#mvp-release-acceptance) while restricted. Obtain the owner's approval.
4. Open TCP 443 for the intended address families in OCI and host rules. Preserve other restrictions. Recheck both origins, probes and downloads from an independent public client. Confirm monitoring stays healthy. On failure restore restrictions immediately. Stop `web` if isolation is uncertain.

## Probes and acceptance

| Check        | Expected result                                                                                                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | `/health` checks liveness. `/ready` checks PostgreSQL on every call and returns 503 when unavailable. Pool acquisition, connection and readiness query deadlines are each five seconds.                                                         |
| Caddy        | Private JSON and socket upgrades on the API origin. [SPA fallback](reference/browser.md#hosting-and-build-checks) only for web documents. Missing assets return 404 even for HTML requests.                                                     |
| Request size | [Caddy](../deploy/Caddyfile) caps bodies at `1MB` (1,000,000 bytes). [Fastify](../apps/api/src/app.ts) sets 1 MiB (1,048,576 bytes) with [smaller route limits](reference/http-api.md#request-body-limits). The tightest applicable limit wins. |
| Timeouts     | Caddy header 10 s and upstream response header 210 s. API receipt 30 s, idle 210 s, keep-alive 5 s.                                                                                                                                             |

See [Caddy request sizes](https://caddyserver.com/docs/caddyfile/directives/request_body) and [size units](https://github.com/dustin/go-humanize/blob/master/bytes.go#L11-L38). Check [branch availability](roadmap.md#phase-6--frontend-redesign) first. The rehearsal requires a complete web build, Docker, OpenSSL and all three Playwright browsers.

```text
npm run build:deployment:test
npm run test:deployment
```

The [deployment rehearsal](../test/deployment/run.mjs) creates and removes an isolated project, TLS material, secrets, volume and mailbox. It covers compiled dependencies, static routing, MIME and cache rules, registration, sessions, rooms and sockets, worker/WASM loading in Chromium, Firefox and WebKit, populated migrations, shutdown, restart and database recovery. [Fallback testing](#application-rollback-compatibility) is optional locally.

Certificate exceptions and mailbox mounts belong only to the fixture. No real email or inference is required. CI targets AMD64 and ARM64 without publishing images or private artifacts. Only the following checks can qualify a live candidate.

## MVP release acceptance

Use the [eight product criteria](product.md#mvp-acceptance-criteria) for one immutable candidate. A [previous rehearsal](roadmap.md#phase-5--analysis-polish-and-release-hardening) cannot qualify it. Keep dated commands, results, revision, any dirty diff identity, OS, Node, npm and browser versions, image IDs and evidence links in the reviewed change or private release record. Rerun affected checks after changes. Pending evidence blocks release.

### Evidence map

Check the [browser suites](reference/testing.md#running-acceptance) and `apps/api/test/` against each row.

| Criterion                    | Automated evidence                                                                                                             | Live or manual evidence                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1. Three modes               | Play and recovery, `ai-human.integration.test.ts`, `room-commands.integration.test.ts`                                         | All modes on the physical matrix including mobile and background recovery                                                           |
| 2. Four providers            | `provider-matrix.integration.test.ts`, adapter fixtures and integrations                                                       | Bounded discovery and legal turns for OpenAI, Anthropic, Google and OpenRouter                                                      |
| 3. AI controls               | Seat setup, telemetry, `ai-controller.integration.test.ts`, `ai-failure-policy.integration.test.ts`                            | Independent seats, Pause, Resume, Step, speed, Stop and explicit recovery                                                           |
| 4. Account, room and history | Identity, deletion, races, admission, privacy, reconnect                                                                       | Google, GitHub, email, sessions, invitations and private history                                                                    |
| 5. Replay and analysis       | Private samples, telemetry, export, worker hashes and MIME                                                                     | Native clipboard, downloads, device recovery and release sources                                                                    |
| 6. Key security              | Browser lifetimes, `credentials.integration.test.ts`, `saved-credential-operations.integration.test.ts`, redaction and restore | [ADR-0004](decisions/0004-bring-your-own-key-security.md), opt-in encryption, independent recovery, secret storage and private logs |
| 7. Automated coverage        | Full baseline, migrations, browser suites, deployment and recovery                                                             | All required CI checks green and final security review                                                                              |
| 8. Accessible UI             | Keyboard, touch, focus, axe, rendered contrast and performance budgets                                                         | Reader speech, zoom, mobile layout and [validation limits](interaction.md#validation-limits)                                        |

### Release checklist

- [ ] Complete [fresh-install acceptance](reference/testing.md#fresh-install-and-migration-acceptance), including `npm run verify`, `npm run db:check`, empty, populated and repeated migrations. Run [all five E2E projects, performance and smoke](reference/testing.md#web-and-release-checks) regardless of scheduled CI cadence.
- [ ] Run [deployment](#probes-and-acceptance) and [recovery](recovery.md#repeatable-acceptance) rehearsals. Verify stop, migration, single-owner restart, reconciliation, promotion and a fresh backup. Record AMD64 and ARM64 results and target-host capacity. Qualify [rollback](#application-rollback-compatibility) for public updates.
- [ ] Complete [dependency and distribution review](#dependency-and-asset-review), including anonymous downloads and [owner review](licensing.md#legal-page-review) of `/privacy.html` and `/terms.html`. Check production secrets, origins, TLS, [response policy](reference/production.md#browser-and-response-security), proxy identity and [limits](reference/production.md#request-and-socket-limits).
- [ ] Complete the [physical matrix including device memory measurements](reference/testing.md#physical-browser-release-matrix) and [screen checklist](interaction.md#accessibility-and-acceptance). Record device, OS, browser, reader versions and speech. Cover real zoom, keyboards, rotation, safe areas, scrolling and background restoration. Leave unavailable systems pending.
- [ ] On the selected host use dedicated test identities during approved maintenance. Check certificate trust, same-site Secure/HttpOnly cookies, SMTP verification and reset inboxes, worker/WASM and private WebSocket reconnect after restart.
- [ ] Check live Google and GitHub consent, client, audience, scopes and exact redirects from `/auth/sign-in`. Include private GitHub email, cancellation, expired state, same-email conflicts, session lookup and sign-out.
- [ ] Complete the [authorized provider checks](#single-turn-provider-check). Keep only provider, model, date, legality and normalized usage or error classification.
- [ ] Verify [monitoring and owner notifications](#install-and-activate-monitoring), [backup capacity](recovery.md#backup-capacity), bucket access, timer, readback, expiry and both [recovery paths](recovery.md#repeatable-acceptance) within target using representative data.
- [ ] Rehearse [offline key rotation and reversal](credential-rotation.md) on an isolated populated copy, including interruption, verification, restart and restoration of both backups with their respective keys.
- [ ] Review every criterion and unresolved defect with the release owner. Approve only when all required evidence passes.

### Single-turn provider check

Obtain explicit authorization, dedicated credentials, selected model IDs, discovery and inference caps and maximum spend **[per provider](reference/providers.md)**. Allow for [catalog pages](architecture/providers.md#ai-provider-boundary) at setup and inside the turn, plus up to three inference calls under the [failure policy](product.md#failure-policy). Enforce caps externally where needed. If the ceiling cannot be guaranteed, leave the check pending.

1. Use a dedicated identity and the [HTTP walkthrough](reference/http-api.md#ai-lifecycle-walkthrough) without browser automation. Discover the approved model. Swap the complete `seats.white` and `seats.black` objects in [`createAiHumanGame`](examples/ai-lifecycle.json) so AI White opens against human Black. Create the game, acquire control and maintain heartbeats.
2. Submit `activeTurn` exactly once. Only the server retries invalid output. Send no human move or further AI turn, even after a pause, timeout or lost reply.
3. Check the authoritative snapshot and safe invocation details. Verify White's move against the initial legal moves. On uncertainty synchronize and recover paused without continuing. Stop heartbeats and explicitly close the unfinished test game. Never retain secrets, headers, cookies or raw payloads.

## Backups and recovery

The [recovery runbook](recovery.md) owns retention, encrypted backups, independent secret recovery, post-snapshot reconciliation and cutover. Preserve [guest expiry and shared retention](product.md#shared-room-retention) on both host paths.

## Dependency and asset review

- Run `npm audit --omit=dev` and `npm audit` on the release lockfile. CI fails on advisories or registry failure. Assess installed versions, production/build/test use, untrusted inputs and reachability. Apply targeted stable fixes and repeat both audits and relevant tests. Document any exception, exposure, owner and review date without lowering CI thresholds. Review OS and base images separately.
- Build from the lockfile, excluding local environments, tests, credentials and old outputs. The unprivileged API image contains compiled code and explicit runtime dependencies. The dependency stage narrows copied manifests to API, chess, contracts and database, drops dev requirements and runs `npm ci --omit=dev --omit=optional --ignore-scripts`. Preserve workspace-local `node_modules`. Check imports and absence of build tools.
- Reject private-environment canaries and test or Sandbox modules in production. Verify test and Sandbox routes are unavailable.
- Check every [public release file](licensing.md#public-release-files) anonymously, including both notices and the legal pages. Follow [source retention](licensing.md#release-procedure) for every distributed version. Use full HTTPS URLs for `/privacy.html` and `/terms.html` in Google Console. Verify branding separately.

## Operational monitoring

The deployment owner responds to [alerts](../scripts/monitoring/policy.ts). Check [measurement definitions, privacy and retention](reference/production.md#operational-monitoring) before interpreting the dashboard. Counts are per collection. Time windows require consecutive observations. A gap preserves open incidents. The three backup rules fire **on the first eligible local observation**.

| Alarm                  | Trigger                                                                                         | First response                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ApiUnavailable`       | Internal API or either HTTPS origin unavailable for 2 min                                       | Check Caddy, TLS, exit codes, rollout and liveness. Keep one API owner.           |
| `DatabaseUnavailable`  | API up, database probe failing for 2 min                                                        | Check PostgreSQL, TLS expiry, disk and pool waits. Preserve data and secrets.     |
| `ServerFailures`       | ≥5 HTTP 5xx for 2 min                                                                           | Check readiness, fixed codes and [rollback](#application-rollback-compatibility). |
| `ResourcePressure`     | RSS ≥900 MiB, loop utilization ≥90%, pool waiters, disk ≥85% or ≥900 room connections for 5 min | Stop nonessential work and check capacity.                                        |
| `ProviderFailures`     | ≥3 timeouts/unavailable for 2 min                                                               | Check egress and provider status. Only users retry.                               |
| `RoomRecoveryFailures` | ≥5 failures/timeouts or ≥30 disconnects for 2 min                                               | Check upgrades, API, database and connection pressure.                            |
| `AnalysisFailures`     | ≥5 analysis 5xx for 2 min                                                                       | Inspect database and persistence. Preserve explicit retry.                        |
| `SlowRequests`         | ≥10 requests over 2 s excluding discovery and AI turns for 5 min                                | Check database waits, loop load and resources.                                    |
| `BackupFailure`        | Failed job                                                                                      | Inspect job, storage access and space. Protect the last good copy.                |
| `BackupStale`          | Successful snapshot older than 24 h                                                             | Check timer, running jobs and latest recovery point.                              |
| `BackupUnknown`        | Success without cadence or unusable evidence                                                    | Check [backup status](recovery.md#backup-evidence) and clocks.                    |
| `MonitoringAbsent`     | No heartbeat for 5 min in OCI                                                                   | Check VM, collector, IAM, ingestion and notification delivery.                    |

OCI adds one minute to the eleven local alert gauges, repeats hourly and sends recovery notifications. It evaluates heartbeat absence separately. After 72 hours an [OCI reset](https://docs.oracle.com/en-us/iaas/Content/Monitoring/Tasks/create-alarm-absence.htm) can occur during an outage. Require fresh heartbeat and probes before closing.

### Install and activate monitoring

1. On the [selected host](#host-and-network), use the API's release for the collector, including rollback. Its service has Docker administration privileges. Restrict it to operators and supply no application credentials.
2. Restrict the VM dynamic group to this instance. Grant `use metrics` only in the chosen compartment for `target.metrics.namespace='neurochess_ops'`. Give the human operator metric-read, alarm-management and Notifications permissions. Confirm free quotas, a private topic and owner subscription. See [Metric access example](https://docs.oracle.com/en-us/iaas/Content/connector-hub/overview.htm#custom-metric-target).
3. Copy the [template](../deploy/monitoring/config.example.json) to `/etc/neurochess/monitor.json` (0600). Set compartment (tenancy OCID for root), topic, container, exact HTTPS origins and paths. Set `backupMaxAgeSeconds` to 86400.
4. **Run `configure` on every new or replacement host before enabling the service.** It prepares the private output directory required by systemd and writes twelve local alarm files without contacting OCI.

```sh
node scripts/monitoring/run.ts configure /etc/neurochess/monitor.json
install -m 0644 deploy/monitoring/journald.conf /etc/systemd/journald@neurochess-monitor.conf
install -m 0644 deploy/monitoring/neurochess-monitor.service /etc/systemd/system/neurochess-monitor.service
systemctl daemon-reload
systemctl enable --now neurochess-monitor
journalctl --namespace=neurochess-monitor -u neurochess-monitor --since '10 minutes ago'
```

Create each reviewed alarm once using the operator identity, for example `oci monitoring alarm create --from-json file:///var/lib/neurochess-monitor/ApiUnavailable.json`. Preserve IDs privately. On replacement reuse them. For changes use `oci monitoring alarm update --alarm-id ... --from-json ... --force` without create-only compartment fields. Never administer alarms from the VM identity.

Use a private [Frankfurt dashboard](https://docs.oracle.com/en-us/iaas/Content/Dashboards/Tasks/widgetmanagement.htm) with namespace `neurochess_ops`, `service=arena`, one-minute refresh and one-hour range. Chart minima for `apiAvailable`, `edgeAvailable`, `databaseReady` and `Heartbeat`. Use maxima for failures (`serverFailures`, `providerFailures`, `roomFailures`, `analysisFailures`), resources (`rssBytes`, `eventLoopUtilization`, `poolWaiting`, `diskUsedPercent`) and backups (`backupFailure`, `backupStale`, `backupUnknown`).

Verify fresh samples and actual firing and recovery delivery, including separate `BackupFailure` and `BackupStale` alerts. Rehearse collector stop through absence and restart. Test API and database interruption in isolation. Local policy clocks and fixture tests cannot prove live ingestion, notification delivery or restore.

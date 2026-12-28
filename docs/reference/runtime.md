# Runtime limits and security

## Proxy trust

Set `TRUSTED_PROXY_IP` to the exact address of the direct reverse proxy in production. It must replace `X-Forwarded-For` with the client address and strip `Forwarded` and `X-Real-IP`. The [API](../../apps/api/src/limits/proxy.ts) rejects missing, chained or scoped addresses from the trusted peer and ignores other peers’ assertions. Auth, HTTP and socket limits share the normalized address.

## Request and socket limits

[Fastify](../../apps/api/src/app.ts) limits requests to 1 MiB (1,048,576 bytes). Apply the [smaller route limits](http-api.md#request-body-limits) where specified. Request receipt times out after 30 seconds, idle connections after 210 seconds and keep-alive after five seconds.

[API policy](../../apps/api/src/limits/policy.ts) uses fixed 60-second windows. IP admission includes invalid requests before parsing or authentication. Clients behind NAT share a budget. IPv4-mapped addresses normalize to IPv4 and IPv6 addresses share a `/64`. After verification use account UUID across sessions or guest UUID before reads, mutations or dispatch.

| Policy          | Traffic                                                       | Per IP/minute | Per verified identity/minute | In-flight requests per API |
| --------------- | ------------------------------------------------------------- | ------------: | ---------------------------: | -------------------------: |
| `bootstrap`     | Guest bootstrap                                               |           120 |                            — |                         32 |
| `auth`          | Auth bridge (additional to existing endpoint limits)          |          3600 |                            — |                        128 |
| `discovery`     | Provider discovery                                            |           120 |                           20 |                         32 |
| `creation`      | Game/room creation and creation-operation issuance            |           240 |                           30 |                         32 |
| `commands`      | Moves, AI turns, history deletion, invitation changes         |          6000 |                          600 |                         64 |
| `control`       | AI controller and lifecycle/recovery commands                 |          4800 |                          240 |                         64 |
| `reads`         | Game, room, history, invocation, profile and credential reads |         12000 |                         1200 |                        128 |
| `credentials`   | Credential and profile writes                                 |           240 |                           30 |                         32 |
| `analysisRead`  | Analysis reads                                                |          4800 |                          600 |                         64 |
| `analysisWrite` | Analysis uploads                                              |          9600 |                         2400 |                         64 |
| `invitation`    | Invitation resolution                                         |            30 |                            — |                         32 |
| `join`          | Invitation join                                               |           120 |                           30 |                         32 |
| `handshake`     | Socket handshakes                                             |           240 |                           60 |  See connection caps below |
| `fallback`      | Other requests, including public probes/unknown routes        |           120 |                            — |                         32 |

- Each category has separate 4,096-entry IP and identity stores. Reclaim expired entries on admission. Reject new entries at capacity without evicting live quotas. Keys contain normalized IPs or internal IDs and fixed categories. Release request slots on completion, timeout or close. Exempt loopback probes and CORS preflight.
- [Auth endpoint budgets](../architecture/identity-and-credentials.md#account-sessions) persist in PostgreSQL. Before admission the bridge prunes counters older than the longest auth window at most once per minute, including on previously unseen addresses. Pruning failure blocks new auth work. Other limits and sockets reset on API restart. Keep one process. These limits cannot guarantee protection against distributed overload.
- Application throttling returns `RATE_LIMITED`, `no-store` and CORS-exposed integer `Retry-After` for the remaining window or one second at capacity. No game change or provider call occurs. Follow [client cooldowns](frontend-integration.md#deadlines-and-rate-limits) and [provider failure rules](../product.md#failure-policy) separately.
- Keep up to 64 endpoint cooldowns per identity lifetime or public page, across route clients. Clear on identity abort. Start on 429 even if the body stalls. Read at most 4 KiB in 200 ms for a diagnostic ID. Preserve pending command IDs. Exercise eight-tab polling, shared NAT, analysis backfill and reconnect bursts independently of controller capacity.

| WebSocket boundary | Limit                                                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connections        | 1,024 per API and 96 per IP including pending authorization. Eight per verified identity.                                                                                                       |
| Deadlines          | Five seconds each for handshake, subscription through synchronization and delivery read. One second to close.                                                                                   |
| Input / output     | One subscription up to 4 KiB, 32 fragments and 32 buffered input chunks. Close on additional messages. Maximum 1 MiB output including next frame.                                               |
| Liveness           | Ping after 15 s and 15 s after each matching pong. Terminate after 10 s without the current echo. At most 60 ping/pong frames per 10 s. Disable auto-pong. Close the flooding socket with 1008. |

Only rate and capacity rejections return 429 on [upgrade](http-api.md#private-room-websocket-protocol). Follow [reconnection policy](../architecture/rooms.md#browser-room-reconnection).

## Browser and response security

The API applies [security headers](../../apps/api/src/security.ts) to JSON, preflight and early errors. Keep API responses private with `no-store`. Revalidate HTML and ordinary files, reserve immutable caching for hashed assets and avoid caching error responses.

- **CSP baseline.** Default to deny. Load scripts, styles, fonts and workers from the web origin. Permit `wasm-unsafe-eval` for Stockfish. Avoid inline scripts, JavaScript `unsafe-eval` and blob workers. Allow the configured API origin and its WSS equivalent for connections. Restrict remote images to the [validated avatar hosts](../../packages/contracts/src/profile.ts). Review the [final policy](../architecture/browser.md#production-csp) with the completed frontend.
- **Both origins.** Require HTTPS, host-only HSTS, `nosniff`, `no-referrer` and `Cross-Origin-Opener-Policy: same-origin`. Deny framing, changes to the document base, camera, microphone, geolocation, payment and USB. Use full-page OAuth. Limit cross-origin resource access to the same origin for web assets and the same site for API responses. The single-threaded engine requires neither SharedArrayBuffer nor COEP.
- **Privacy.** Follow [diagnostic redaction](http-api.md#diagnostics). Keep automatic request logging off. Never include private URLs, headers, bodies or credentials in logs or CSP reports.
- **Verification.** Check [browser startup settings](../architecture/browser.md#composition) and normal worker activity for CSP violations. Verify that inline scripts, external images outside the allowlist and unexpected connections are blocked. Check referrers and logs for invitation and callback data.

## Health checks

`GET /health` reports API liveness. `GET /ready` checks PostgreSQL on every request and returns 503 when unavailable. The [database client](../../packages/database/src/client.ts) applies five-second deadlines to pool acquisition, connection and readiness queries. [Shutdown](../../apps/api/src/shutdown.ts) allows up to 210 seconds to close the server and database.

## Private metrics

[`GET /internal/operations`](../../apps/api/src/monitoring/http.ts) returns a [protocol 1 snapshot](../../packages/contracts/src/operations.ts) as JSON. Only direct loopback requests without `Origin`, `Forwarded`, `X-Real-IP` or `X-Forwarded-*` may read it. Other callers receive 404.

Only bounded numbers and fixed categories belong in the snapshot. Exclude identities, IPs, URLs, game data, credentials and raw errors. Metrics must never affect a game result or trigger inference.

### Interpreting measurements

| Timing prefix        | One observation covers                                                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gameRestore`        | Replaying an authorized game's UCI history in the chess engine, excluding SQL and snapshot projection                                                                                                                                  |
| `aiTurn`             | One successfully reserved execution from command entry through outcome or recovery, including discovery and invalid-output retries                                                                                                     |
| `providerRequest`    | One dispatched HTTP request through body receipt or failure, counting catalog pages separately and excluding authorization and JSON parsing                                                                                            |
| `databaseLock`       | One completed identity, game or shared-room lock operation in the game repository, including SQL round trips and the guest validity read. Use the [benchmark](../../apps/api/test/benchmark/backend-baseline.md) to isolate contention |
| `roomReconciliation` | One periodic socket refresh through queuing its revision frame, including access checks and any required snapshot                                                                                                                      |

Counters accumulate over the API process lifetime. Compare snapshots from the same process. Timers can overlap. Slow requests exclude AI turns and discovery. Public probes do not count as server failures.

- `controllerSweepFailures` counts sweeps with any failed game or database error once per sweep.
- `smtpPending` counts unfinished sends and `smtpFailures` counts failed deliveries.
- `eventLoopDelayMaxMs` includes the 10 ms sampling period and is unavailable until the first observation.

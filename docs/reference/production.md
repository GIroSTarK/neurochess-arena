# Production limits, response policy and metrics

Use the [operations runbook](../operations.md) for deployment, [proxy trust](../operations.md#proxy-trust), [probe deadlines and request size](../operations.md#probes-and-acceptance), [alert response](../operations.md#operational-monitoring) and [release acceptance](../operations.md#mvp-release-acceptance).

## Request and socket limits

[API policy](../../apps/api/src/limits/policy.ts) uses fixed 60-second windows. IP admission includes invalid requests before parsing or authentication. Clients behind NAT share a budget. IPv4-mapped addresses normalize to IPv4 and IPv6 addresses share a `/64`. After verification use account UUID across sessions or guest UUID before reads, mutations or dispatch.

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

The [Caddyfile](../../deploy/Caddyfile) covers static documents, assets, proxy failures and both origins. The API applies JSON protections before routing, including preflight and early failures.

| Resource                       | Cache policy                                                    |
| ------------------------------ | --------------------------------------------------------------- |
| API and auth                   | `no-store`, enforced again at the proxy. No intermediate cache. |
| Static HTML and ordinary files | Revalidate. Keep private data out of HTML.                      |
| Hashed `/assets/*`             | Immutable for one year                                          |
| `/engines/*`                   | `max-age=3600`                                                  |
| Static errors                  | `no-store`                                                      |

- **Current CSP.** The [redesign decision](../architecture/browser.md#production-csp) remains open. The checked-in policy defaults to deny. Load scripts, styles, fonts and workers from the web origin only. Permit `wasm-unsafe-eval` for Stockfish. No inline scripts, JavaScript `unsafe-eval` or blob workers. Use the exact `BETTER_AUTH_URL` for API fetches and `VITE_API_BASE_URL`. Caddy derives the WSS origin. Images allow self, HTTPS `googleusercontent.com` and subdomains, and `avatars.githubusercontent.com`, subject to profile validation. Rehearse any change to engine, origin or image provider. See [CSP WASM policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src#unsafe_webassembly_execution), [Caddy headers](https://caddyserver.com/docs/caddyfile/directives/header).
- **Both origins.** Require `nosniff`, deny framing and base changes, set `no-referrer`, one year of host-only HSTS without preload or subdomains, and `Cross-Origin-Opener-Policy: same-origin`. Use full-page OAuth. Disable camera, microphone, geolocation, payment and USB while allowing invitation copy. Resource policy is `same-origin` on web and `same-site` on API. The single-threaded engine requires neither SharedArrayBuffer nor COEP. [Opener policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy).
- **Privacy.** Disable Caddy request/error-request and automatic API request logs. Follow [diagnostic redaction](http-api.md#diagnostics). No raw headers, bodies or CSP reports containing private URLs. Keep invitation fragments in memory and callbacks token-free.
- **Rehearsal.** Use [browser startup settings](../architecture/browser.md#composition). Require zero violations during normal page and worker activity. Test blocked inline scripts, external images and connections. Check referrers and both logs for callback and invitation canaries. Avatar and consent pages use fixtures. Initiation, state cookies and cancellation use the compiled API. Verify real consent and token exchange separately.

## Operational monitoring

The matching [host collector](../../scripts/monitoring/run.ts) reads `GET /internal/operations` via `docker exec`. Only a direct loopback peer without `Origin`, `Forwarded`, `X-Real-IP` or `X-Forwarded-*` can read it. Other requests, including through Caddy, receive 404. No published port or dashboard.

- **Contract.** One [protocol 1 snapshot](../../packages/contracts/src/operations.ts) as JSON. Missing fields, invalid measurements or an unsupported version mark the API unavailable. Discard unknown fields. Startup, listening, readiness changes and shutdown use fixed events.
- **Privacy.** Only bounded numbers and fixed categories. No identities, IPs, URLs, game data, credentials or raw errors. Keep provider authentication, quota, invalid output, cancellation and client rejections separate from infrastructure failures. Monitoring cannot change a result or retry inference.
- **Intervals.** Compare consecutive valid samples. First sample, recovery from a failed scrape, gaps over 90 s and unexplained counter decreases reset the baseline. On detected API restart use only new-process counts. Missing values stay unavailable. Collector restart resets local alerts and remembered [backup evidence](../recovery.md#backup-evidence).

### Interpreting measurements

| Timing prefix        | One observation covers                                                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gameRestore`        | Replaying an authorized game's UCI history in the chess engine, excluding SQL and snapshot projection                                                                                                                                  |
| `aiTurn`             | One successfully reserved execution from command entry through outcome or recovery, including discovery and invalid-output retries                                                                                                     |
| `providerRequest`    | One dispatched HTTP request through body receipt or failure, counting catalog pages separately and excluding authorization and JSON parsing                                                                                            |
| `databaseLock`       | One completed identity, game or shared-room lock operation in the game repository, including SQL round trips and the guest validity read. Use the [benchmark](../../apps/api/test/benchmark/backend-baseline.md) to isolate contention |
| `roomReconciliation` | One periodic socket refresh through queuing its revision frame, including access checks and any required snapshot                                                                                                                      |

Compare like workloads using interval `Count`, `MeanMs` and `P95Ms`. Timers overlap. Use histogram differences and the nearest-rank bucket upper bound (doubling from 0.25 to 262144 ms). Overflow has no p95. Idle intervals have no latency estimate.

- Mean latency covers completed work. Slow counts exclude AI turns and discovery. Public probes do not count as server errors. Room failures include reconnect synchronization.
- `controllerSweepFailures` counts sweeps with any failed game or database error once per sweep. Investigate persistent deltas even if other games pause.
- `smtpPending` samples unfinished sends. `smtpFailures` counts interval failures. Short bursts can escape sampling. Check SMTP availability and drain time if pending grows.
- `eventLoopDelayMaxMs` includes the 10 ms sampling period and is unavailable until the first observation.

### Export and retention

Every minute the Node 24 collector checks the API, both HTTPS origins, disk and backup status. [Edge probes](../../scripts/monitoring/runtime.ts) require trusted TLS and direct HTTP 200 within five seconds for HEAD requests to the API's `/health` and the web root. It skips overlapping work, caps subprocess output at 32 KiB and 20 seconds, discards stderr and retains no queue or spool. Export failures produce fixed transitions.

- Send one batch to Frankfurt with OCI CLI and instance-principal authentication. Only `service=arena` identifies the series. Export only `P95Ms` for the five timers to fit the 50-stream limit. See [OCI's 50-stream limit](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/monitoring/metric-data/post.html), [OCI custom metrics](https://docs.oracle.com/en-us/iaas/Content/Monitoring/Tasks/publishingcustommetrics.htm).
- Read the latest private dashboard and `status.json` via trusted SSH transfer. Keep files at 0600 inside `/var/lib/neurochess-monitor` (0700), outside Caddy. Treat data older than 90 seconds as stale.
- Retain three 10 MiB Docker logs per service. Limit the separate collector journal to 30 MiB on disk, 10 MiB at runtime and seven days. Restrict OCI metrics, dashboards, topic and alert mail to operators. OCI retains metric definitions and alarm history for 90 days with resolution limits. Apply the mailbox retention policy. See [OCI storage limits](https://docs.oracle.com/en-us/iaas/Content/Monitoring/Concepts/monitoringoverview.htm#Storage), [journal retention](https://www.freedesktop.org/software/systemd/man/252/journald.conf.html).

# Backend baseline before refactoring

Measured on 2026-12-15 against the application at `c10ee76`. A single Node 24.24.0 process ran TypeScript with `tsx` on Windows 10.0.26300, Intel Core Ultra 5 225F. PostgreSQL 18.7 ran on loopback in the disposable Compose service with tmpfs storage. Docker Desktop's Linux VM had 10 CPUs and 15.4 GiB of memory. The measurement used only the primary test service.

In the last 20 turns the median AI turn took 1.32 s, up from 116 ms in the first 20. Each turn still performed seven history reads across nine transactions. At 220 plies a single aggregate restore took 190 ms at the median. Repeated restoration is a candidate for profiling before changing the execution fences.

## Repeat the comparison

Follow the [test database instructions](../../../../docs/reference/testing.md#postgresql-integration-tests) and use the same dependencies, machine and Docker resources for both revisions. Run each revision on a fresh disposable service, one process at a time, without other tests. Use the same [runner](backend.ts), [probes](backend-metrics.ts) and fixed 220-ply line on both revisions. Compare matching checkpoints and check the query counts before interpreting differences in timings.

For new comparisons, record both application revisions, the runner and probe revisions, and any local changes.

```text
npm run infra:test:up
npm run benchmark:backend
npm run infra:test:down
```

The historical comparisons identify the commits that introduced the changes and measurements. The reports do not establish the exact working tree for each run. To inspect the runner and probes, read `test/performance/backend.ts` and `test/performance/backend-metrics.ts` at the commit containing each comparison. The initial baseline appears in `c6ebabe`.

The runner prints the environment followed by three ply checkpoints and a separate history-clear summary. The current invocation workload measures a full read, a revision miss and an unchanged response. The v1 and v2 columns below describe the formats available during the recorded runs. Each series has 20 observations, including the first. Pairs below give median / p95. The median averages the two middle values and p95 uses the 19th sorted observation. Counts and sizes with equal median and p95 appear once. Timer histograms use Node's percentiles with their own sample counts. Rerun if studying a small difference or a tail latency change.

## Workload

- One guest AI vs AI game and one private account vs guest room follow the same legal UCI sequence from the standard position. At each checkpoint the runner verifies that both positions match the independently restored game.
- AI turn and room move windows start at 0–19, 80–99 and 200–219 completed plies. All other operations repeat at the ending length. Intervening moves and extra lease renewals run outside the samples. The scripted adapter supplies one catalog and one accepted move per ply, calls both pre-dispatch checks and never sends a network request. Each attempt has no commentary or usage.
- HTTP uses Fastify injection with real authentication, PostgreSQL and serialization. Bytes count the uncompressed body. The AI turn also parses the returned snapshot to drive the next request. Heartbeats renew the active lease. The full-response benchmark sends the previous revision and the compact benchmark sends the current one. Telemetry reads the full attempt history. Restore measures `restoreGame` alone on the UCI prefix.
- WS measures one unchanged subscriber's server-side reconciliation from `refresh(true)` through authorization and serialization of the revision frame, after initial synchronization. The frame size excludes WebSocket framing. No socket network round trip, reconnect or 15-second timer wait is included.
- History clear calls the service for an owner with 200 aborted rooms, two accounts and one sample per participant in each room. The runner restores the owner's access and samples outside each measurement and checks that the opponent retains all 200 entries and samples. SQL counts include transaction control and any post-commit guest scan. The advisory lock hold estimate ends at commit acknowledgement.
- Room analysis uploads the latest 21 or 32 synthetic samples for the owner, including the current position. A warm-up validates the upload. Before every measured write the runner removes only the samples of this fixture room, so each write inserts all rows. A separate pool holds the shared advisory lock until PostgreSQL reports at least 5 ms of waiting by a blocked writer.

## Per-operation results

All times are milliseconds. CPU is Node process user plus system time, with coarse OS accounting. The mean helps interpret quantized samples. Loop delay is the timer interval recorded by `monitorEventLoopDelay` at 1 ms resolution, including short timer yields around each operation. The analysis times include blocker and polling overhead in the same process. PostgreSQL CPU and external provider latency are outside this measurement.

| Ply | Operation     |              Wall |             CPU | Mean CPU |           Loop | Loop n |
| --: | ------------- | ----------------: | --------------: | -------: | -------------: | -----: |
|  20 | AI turn       |   115.60 / 185.20 |   101.5 / 156.0 |    99.25 |    1.05 / 7.96 |   1590 |
|  20 | restore       |     14.11 / 18.26 |     16.0 / 16.0 |    14.85 |  13.72 / 18.38 |     41 |
|  20 | heartbeat     |     29.47 / 33.29 |     31.0 / 32.0 |    23.40 |   1.11 / 18.64 |    265 |
|  20 | invocations   |     29.42 / 33.13 |     16.0 / 31.0 |    21.85 |   1.13 / 19.84 |    248 |
|  20 | WS reconcile  |     29.29 / 32.97 |     16.0 / 32.0 |    22.65 |   1.08 / 17.76 |    280 |
|  20 | room analysis |     71.77 / 80.72 |     31.5 / 48.0 |    35.05 |    1.01 / 1.93 |   1125 |
| 100 | AI turn       |   726.32 / 804.16 |   679.5 / 749.0 |   677.30 |   1.04 / 91.88 |   1447 |
| 100 | restore       |    94.05 / 109.61 |    94.0 / 109.0 |    93.75 | 25.97 / 109.71 |     45 |
| 100 | heartbeat     |   114.47 / 129.25 |   108.5 / 125.0 |   103.10 |  1.08 / 103.42 |    246 |
| 100 | invocations   |   119.21 / 129.15 |   109.0 / 125.0 |   108.60 |  1.21 / 104.53 |    252 |
| 100 | WS reconcile  |   115.29 / 122.01 |    94.0 / 110.0 |   100.75 |  1.05 / 101.25 |    255 |
| 100 | room analysis |   171.25 / 189.85 |   125.0 / 156.0 |   127.30 |    1.01 / 1.76 |   1411 |
| 220 | AI turn       | 1320.36 / 1367.12 | 1250.0 / 1329.0 |  1256.25 |  1.05 / 175.24 |   1612 |
| 220 | restore       |   190.33 / 224.28 |   172.0 / 218.0 |   178.90 | 21.45 / 209.85 |     46 |
| 220 | heartbeat     |   207.04 / 222.31 |   188.0 / 219.0 |   195.35 |  1.06 / 188.74 |    275 |
| 220 | invocations   |   205.98 / 235.31 |   203.0 / 219.0 |   198.40 |  1.28 / 188.61 |    273 |
| 220 | WS reconcile  |   212.09 / 227.72 |   203.0 / 234.0 |   207.00 |  1.12 / 189.66 |    298 |
| 220 | room analysis |   285.84 / 327.03 |   218.5 / 266.0 |   217.95 |    1.02 / 1.93 |   1604 |

## Database work and response sizes

The driver counts every SQL call in the operation, including transaction control. Transactions count explicit `BEGIN` statements. History reads count selects from `moves`. The observer pool, fixture preparation and independent cleanup timers are excluded. Restore uses no SQL and has no response body.

| Ply | Operation     |           Bytes | SQL | Transactions | History reads |
| --: | ------------- | --------------: | --: | -----------: | ------------: |
|  20 | AI turn       |   1774.5 / 2782 | 110 |            9 |             7 |
|  20 | heartbeat     |            2937 |  17 |            3 |             1 |
|  20 | invocations   |           10224 |  15 |            3 |             1 |
|  20 | WS reconcile  |              93 |  18 |            2 |             1 |
|  20 | room analysis |            6412 |  65 |            1 |             1 |
| 100 | AI turn       | 10891.5 / 11783 | 110 |            9 |             7 |
| 100 | heartbeat     |           12002 |  17 |            3 |             1 |
| 100 | invocations   |           50959 |  15 |            3 |             1 |
| 100 | WS reconcile  |              94 |  18 |            2 |             1 |
| 100 | room analysis |            9542 |  87 |            1 |             1 |
| 220 | AI turn       | 23159.5 / 23975 | 110 |            9 |             7 |
| 220 | heartbeat     |           24158 |  17 |            3 |             1 |
| 220 | invocations   |          112519 |  15 |            3 |             1 |
| 220 | WS reconcile  |              94 |  18 |            2 |             1 |
| 220 | room analysis |            9120 |  87 |            1 |             1 |

## Lock timings

Each row summarizes individual lock acquisitions in milliseconds. Game is the game row and rooms is the shared advisory lock. Acquire includes the lock query and client round trip. Hold runs from receiving the lock result to receiving the commit acknowledgement, an application-side estimate. Wait is the lower bound observed from PostgreSQL `pg_locks.waitstart` just before releasing the controlled blocker. Dashes mean no deliberate blocking or server wait probe.

| Ply | Operation     | Lock  |   n |       Acquire |          Wait |              Hold |
| --: | ------------- | ----- | --: | ------------: | ------------: | ----------------: |
|  20 | AI turn       | game  | 140 | 0.638 / 0.937 |             — |   13.357 / 25.175 |
|  20 | heartbeat     | game  |  20 | 0.586 / 0.847 |             — |   21.107 / 24.123 |
|  20 | room analysis | rooms |  20 | 6.078 / 7.112 | 5.197 / 5.803 |   57.471 / 67.205 |
|  20 | room analysis | game  |  20 | 0.576 / 0.700 |             — |   55.124 / 65.186 |
| 100 | AI turn       | game  | 140 | 0.526 / 0.778 |             — |  98.952 / 116.815 |
| 100 | heartbeat     | game  |  20 | 0.495 / 0.673 |             — | 107.339 / 119.563 |
| 100 | room analysis | rooms |  20 | 6.221 / 6.498 | 5.265 / 5.576 | 157.954 / 175.381 |
| 100 | room analysis | game  |  20 | 0.566 / 0.861 |             — | 155.608 / 173.260 |
| 220 | AI turn       | game  | 140 | 0.583 / 0.922 |             — | 183.424 / 199.294 |
| 220 | heartbeat     | game  |  20 | 0.606 / 0.843 |             — | 199.191 / 211.710 |
| 220 | room analysis | rooms |  20 | 6.356 / 7.220 | 5.373 / 5.744 | 269.161 / 310.518 |
| 220 | room analysis | game  |  20 | 0.741 / 1.119 |             — | 266.309 / 308.319 |

## AI dispatch comparison

On 2026-12-16 the same runner and environment measured `c9a8d4f` and the BE-02.04 / BE-04.01 changes recorded in `f35b9df` on separate fresh test services. The figures below cover 20 AI turns per window, in milliseconds. Wall and game-row lock hold show median / p95. Each window includes 140 lock acquisitions. CPU is the mean process time per turn.

| Completed plies |       Wall before |      Wall after | CPU before | CPU after |     Hold before |    Hold after |
| --------------: | ----------------: | --------------: | ---------: | --------: | --------------: | ------------: |
|            0–19 |   124.20 / 177.06 |  95.15 / 111.74 |      92.95 |     53.10 |   13.08 / 24.78 |  5.43 / 23.18 |
|           80–99 |   736.06 / 800.20 | 266.39 / 319.02 |     682.90 |    218.75 | 100.05 / 121.64 | 4.99 / 121.91 |
|         200–219 | 1382.85 / 1483.39 | 473.61 / 502.56 |    1322.70 |    424.30 | 194.37 / 214.12 | 4.96 / 219.71 |

Each turn still made one scripted discovery and one inference across nine transactions. History reads fell from seven to two and SQL calls from 113 to 112. Five intermediate checks no longer replay moves. The two full restorations still hold the game lock, and p95 hold time rose slightly in the two longer windows. This guest workload excludes saved-key decryption and provider network latency.

## Query and polling comparison

On 2026-12-18 the runner measured `f94c50a` and the BE-05.01–03 changes recorded in `1c7e356` on separate fresh test services. Both runs used the environment above, the same moves and 20 samples per series. The write probe times the game repository transaction from entry through commit acknowledgement, including lock waits. The room move probe uses the service directly with alternating account and guest participants.

SQL counts include transaction control. At each checkpoint an AI turn went from 112 to 98 calls across nine transactions and WS reconciliation from 18 to 16 across two. Median room move calls fell from 18.5 to 18, with p95 unchanged at 20. The [HTTP regression tests](../game-polling.integration.test.ts) also check routing and name lookups.

For unchanged positions, the comparison pairs the original full responses with the new opt-in polls. Bytes count uncompressed JSON bodies. Times are median / p95 in milliseconds. Invocation reads have no write transaction.

| Ply | Operation   | Bytes before → after |       Wall before |     Wall after |      Write before |   Write after |
| --: | ----------- | -------------------: | ----------------: | -------------: | ----------------: | ------------: |
|  20 | heartbeat   |            2937 → 79 |   26.579 / 30.196 | 9.656 / 12.075 |   21.808 / 23.046 | 5.195 / 6.335 |
|  20 | invocations |           10204 → 79 |   26.705 / 30.055 |  8.038 / 8.601 |                 — |             — |
| 100 | heartbeat   |           12002 → 80 | 108.023 / 118.031 | 9.501 / 11.557 | 103.011 / 112.174 | 5.097 / 7.109 |
| 100 | invocations |           50849 → 80 | 106.674 / 112.510 |  7.521 / 8.029 |                 — |             — |
| 220 | heartbeat   |           24158 → 80 | 181.860 / 187.679 | 9.501 / 11.263 | 176.810 / 182.631 | 5.045 / 6.259 |
| 220 | invocations |          112171 → 80 | 183.667 / 189.578 |  8.548 / 9.285 |                 — |             — |

Heartbeat SQL calls fell from 19 to 17 and invocation reads from 15 to 13. Neither conditional hit reads moves. Computing the invocation revision still scans ordered turn and attempt metadata in PostgreSQL. A changed journal returns all attempts. The runner also measures the default full responses on the updated server for comparison.

At 220 plies the updated full heartbeat and invocation reads still took 184.868 and 187.319 ms at the median. Fewer queries alone did not consistently reduce latency for operations that replay the whole position.

## Full telemetry and rejected controller requests

The review run on 2026-12-18 repeated the same workload with fresh test services before and after moving lease checks ahead of replay. Commit `1c7e356` includes the change and both sets of results. The review run has no separately recorded baseline revision. Each cell gives median / p95 wall time in milliseconds over 20 requests. The four telemetry columns come from the second run. A miss supplies a valid but different revision for the same journal. The runner checks that both full v2 paths return identical bytes.

| Ply |           Full v1 | Full v2, no revision |           v2 miss |         v2 hit | Rejected heartbeat before | Rejected heartbeat after |
| --: | ----------------: | -------------------: | ----------------: | -------------: | ------------------------: | -----------------------: |
|  20 |   27.224 / 33.275 |      27.949 / 33.437 |   28.288 / 32.583 |  8.026 / 9.132 |           24.981 / 31.106 |          10.016 / 12.438 |
| 100 | 111.812 / 121.553 |    116.683 / 126.608 | 119.615 / 129.776 |  8.038 / 9.418 |         122.551 / 133.315 |           9.047 / 13.294 |
| 220 | 197.505 / 209.201 |    206.415 / 219.810 | 201.423 / 218.120 | 8.837 / 10.289 |         210.705 / 227.090 |           8.814 / 10.395 |

For this active guest game the full v1 read used 15 SQL calls. Both full v2 paths used 16. PostgreSQL computes the revision first, then the API reads turns and attempts again in the same read-only transaction. The extra query keeps one revision formula in PostgreSQL. A hit used 13 calls and skipped replay and report loading. The per-table test probe counts SELECT statements referencing each table through FROM or JOIN, including subqueries. These counts do not measure physical scans.

With the wrong controller ID and no version header, the server returned `409 AI_CONTROLLER_LOST` in both runs. SQL calls fell from 16 to 15 and move-history reads from one to zero.

## Stockfish batch comparison

On 2026-12-18 the room analysis workload above ran against `1c7e356` and the batched writer recorded in `b5019b1` on fresh PostgreSQL 18.7 test services. Each checkpoint used the same history and 20 uploads of new samples per run. SQL counts cover the whole HTTP request. Times are median / p95 in milliseconds.

| Ply | Samples | SQL before → after |       Wall before |        Wall after | Room gate held before | Room gate held after |
| --: | ------: | -----------------: | ----------------: | ----------------: | --------------------: | -------------------: |
|  20 |      21 |            65 → 25 |   68.325 / 74.259 |   43.991 / 47.677 |       53.515 / 59.904 |      28.574 / 31.474 |
| 100 |      32 |            87 → 25 | 163.523 / 168.961 | 134.716 / 140.351 |     149.454 / 155.017 |    118.712 / 124.061 |
| 220 |      32 |            87 → 25 | 263.595 / 282.195 | 198.768 / 216.238 |     249.548 / 265.375 |    183.554 / 197.824 |

Both versions used one transaction and one history read per request and returned the same number of bytes. The [batch tests](../analysis-policy.integration.test.ts) also check mixed uploads and repeats. One ordered locking read covers the requested plies. A single upsert saves changed rows, and a repeat skips the upsert.

Event loop delay p95 rose at all three checkpoints, from 1.913 to 15.155 ms, 1.743 to 19.677 ms and 1.806 to 19.137 ms respectively. The histogram samples timer intervals across the run. At 100 plies it recorded 1,392 intervals before batching and 550 after. Both runs still replayed the history synchronously on every upload.

## Shared history and WebSocket comparison

On 2026-12-18 the runner measured `b5019b1` and the BE-05.05–06 changes recorded in `f6da76d` on separate fresh PostgreSQL 18.7 services in the environment above. Both runs used the same fixtures and 20 samples per operation. Times are median / p95 in milliseconds.

| Operation       | SQL before → after |       Wall before |      Wall after |
| --------------- | -----------------: | ----------------: | --------------: |
| Clear 200 rooms |           611 → 13 | 325.094 / 371.498 | 10.585 / 12.259 |
| WS at 20 plies  |             16 → 1 |   26.753 / 30.092 |   2.521 / 2.897 |
| WS at 100 plies |             16 → 1 | 122.145 / 128.882 |   2.342 / 2.739 |
| WS at 220 plies |             16 → 1 | 185.655 / 196.921 |   2.466 / 2.864 |

History clear held the shared gate for 322.248 / 368.929 ms before batching and 8.886 / 10.428 ms after. Both runs used one transaction. The opponent retained every room, so this series excludes the cost of physical deletion and guest expiry. The [batch tests](../room-history-batch.integration.test.ts) cover mixed ownership, last access and overlapping sweeps.

Each unchanged socket check went from two explicit transactions and one move-history read to one authorized statement with no move-history read. Revision frames stayed at 93, 94 and 94 bytes. The measurements cover one subscriber. Subscriptions, reconnects and changed projections still restore the full game. The [recovery tests](../room-recovery.integration.test.ts) cover missed publications, including name changes and anonymization at the same revision.

The event loop delay p95 rose for history clear (1.446 to 34.472 ms) and the 20-ply socket check (18.416 to 20.857 ms). The shorter runs recorded 227 and 56 timer intervals respectively, down from 6,634 and 259. These small histograms include gaps between samples and cannot establish sustained throughput.

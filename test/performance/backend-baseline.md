# Backend baseline before refactoring

Measured on 2026-12-15 against the application at `c10ee76`. A single Node 24.24.0 process ran TypeScript with `tsx` on Windows 10.0.26300, Intel Core Ultra 5 225F. PostgreSQL 18.7 ran on loopback in the disposable Compose service with tmpfs storage. Docker Desktop's Linux VM had 10 CPUs and 15.4 GiB of memory. The measurement used only the primary test service.

In the last 20 turns the median AI turn took 1.32 s, up from 116 ms in the first 20. Each turn still performed seven history reads across nine transactions. At 220 plies a single aggregate restore took 190 ms at the median. Repeated restoration is a candidate for profiling before changing the execution fences.

## Repeat the comparison

Follow the [test database instructions](../../docs/reference/testing.md#postgresql-integration-tests) and use the same dependencies, machine and Docker resources for both revisions. Run each revision on a fresh disposable service, one process at a time, without other tests. Use the same [runner](backend.ts), [probes](backend-metrics.ts) and fixed 220-ply line on both revisions. Compare matching checkpoints and check the query counts before interpreting differences in timings.

```text
npm run infra:test:up
npm run benchmark:backend
npm run infra:test:down
```

The runner prints the environment followed by three JSON summaries. Each series has 20 observations, including the first. Pairs below give median / p95. The median averages the two middle values and p95 uses the 19th sorted observation. Counts and sizes with equal median and p95 appear once. Timer histograms use Node's percentiles with their own sample counts. Rerun if studying a small difference or a tail latency change.

## Workload

- One guest AI vs AI game and one private account vs guest room follow the same legal UCI sequence from the standard position. At each checkpoint the runner verifies that both positions match the independently restored game.
- AI turn windows start at 0–19, 80–99 and 200–219 completed plies. All other operations repeat at the ending length. Intervening moves and extra lease renewals run outside the samples. The scripted adapter supplies one catalog and one accepted move per ply, calls both pre-dispatch checks and never sends a network request. Each attempt has no commentary or usage.
- HTTP uses Fastify injection with real authentication, PostgreSQL and serialization. Bytes count the uncompressed body. The AI turn also parses the returned snapshot to drive the next request. Heartbeats renew the active lease. Telemetry reads the full attempt history. Restore measures `restoreGame` alone on the UCI prefix.
- WS measures one unchanged subscriber's server-side reconciliation from `refresh(true)` through authorization and serialization of the revision frame, after initial synchronization. The frame size excludes WebSocket framing. No socket network round trip, reconnect or 15-second timer wait is included.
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

On 2026-12-16 the same runner and environment measured `c9a8d4f` and the BE-02.04 / BE-04.01 changes on separate fresh test services. The figures below cover 20 AI turns per window, in milliseconds. Wall and game-row lock hold show median / p95. Each window includes 140 lock acquisitions. CPU is the mean process time per turn.

| Completed plies |       Wall before |      Wall after | CPU before | CPU after |     Hold before |    Hold after |
| --------------: | ----------------: | --------------: | ---------: | --------: | --------------: | ------------: |
|            0–19 |   124.20 / 177.06 |  95.15 / 111.74 |      92.95 |     53.10 |   13.08 / 24.78 |  5.43 / 23.18 |
|           80–99 |   736.06 / 800.20 | 266.39 / 319.02 |     682.90 |    218.75 | 100.05 / 121.64 | 4.99 / 121.91 |
|         200–219 | 1382.85 / 1483.39 | 473.61 / 502.56 |    1322.70 |    424.30 | 194.37 / 214.12 | 4.96 / 219.71 |

Each turn still made one scripted discovery and one inference across nine transactions. History reads fell from seven to two and SQL calls from 113 to 112. Five intermediate checks no longer replay moves. The two full restorations still hold the game lock, and p95 hold time rose slightly in the two longer windows. This guest workload excludes saved-key decryption and provider network latency.

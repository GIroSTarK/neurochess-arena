# PostgreSQL query plans

On 2026-12-18 the [SQL benchmark](sql.ts) ran against the database package and migrations at `f6da76d` and again with the revised queries and [migration 0006](../../../../packages/database/drizzle/0006_room_creation_game_index.sql). The largest reductions came from filtering history by account and skipping seats without guests. Only the creation operation foreign key needed a new index.

## Reproduce

Use the [isolated PostgreSQL setup](../../../../docs/reference/testing.md#backend-benchmark) and run `npm run benchmark:sql --silent`. The first JSON line gives the server version and index size in bytes. Subsequent lines contain one statement each, in execution order within each named operation. Each includes a complete plan from the 11th fastest run, execution time and WAL summaries, and the creation operation trigger time where applicable. To compare revisions, keep the runner and [fixture](sql-fixture.sql) fixed and change the database package and its migration journal together.

Both runs used Node 24.24.0 on Windows 10.0.26300, Core Ultra 5 225F, and PostgreSQL 18.7 on the primary Compose tmpfs service in Docker Desktop with 10 CPUs and 15.4 GiB. Each started with a fresh database. The fixture contains 10,001 accounts with profiles, 10,000 guests, 60,000 terminal solo games, 1,000 unfinished AI games, 20,000 terminal rooms, 162,000 seats and 10,000 creation operations. The 100,120 AI turns have 110,132 attempts. Position strings and move records are structural fixtures for SQL only.

After `VACUUM ANALYZE`, the runner captures the actual parameterized repository statements in a rolled-back transaction. It replays them in order with `EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON)`, including the locks and access removals that precede the deletes. Each pass ends in rollback. One warm-up precedes 20 measured passes. The last statement is a synthetic batch update that isolates the cost of assigning 500 pending operations to their games. The application consumes one operation at a time.

## Measurements

Times are PostgreSQL execution milliseconds, median / p95. Hits are shared buffer hits at the root of each representative plan, before → after. All listed plans reported zero shared reads. For deletes the affected count comes from the child of `ModifyTable` and the FK call count. The root emits no rows. Trigger timing is included in statement time and reported separately below.

| Statement                                | Actual rows |       Before, ms |       After, ms |             Hits |
| ---------------------------------------- | ----------: | ---------------: | --------------: | ---------------: |
| History, first page                      |          21 |  13.182 / 14.143 |   0.304 / 0.343 |      6,361 → 186 |
| History, after row 20                    |          21 |  17.682 / 19.452 |   0.274 / 0.341 |      7,041 → 184 |
| Controller candidates                    |          38 |  18.624 / 19.302 |   0.661 / 0.823 |      6,396 → 466 |
| Controllers, after row 20                |          18 |   8.823 / 10.488 |   0.817 / 0.915 |    6,366 → 1,926 |
| Model attempts                           |         242 |    0.556 / 0.662 |   0.552 / 0.624 |        888 → 888 |
| Attempt revision                         |           1 |    0.561 / 0.917 |   0.591 / 0.646 |        888 → 888 |
| Lock rooms losing last account access    |          32 |    0.223 / 0.266 |   0.221 / 0.256 |        259 → 259 |
| Delete those rooms                       |          32 |  20.309 / 22.824 | 12.272 / 13.622 |        383 → 383 |
| Find expired guests eligible for cleanup |           1 | 97.558 / 104.668 | 17.401 / 19.948 | 282,468 → 52,746 |
| Lock eligible games for that guest       |          32 |    0.217 / 0.238 |   0.199 / 0.301 |        269 → 269 |
| Delete that guest's rooms                |          32 |  20.865 / 22.275 | 12.355 / 13.395 |        189 → 189 |
| Assign operation results                 |         500 |   9.288 / 10.191 |  9.897 / 10.984 |    6,893 → 7,981 |

### Plan changes

- **History.** The original sequential scan rejected 80,878 games. The two disjoint branches of `UNION ALL` use `games_account_history_idx` for 80 solo games and `room_history_access_user_idx` plus primary key lookups for 42 retained rooms. One timestamp and UUID ordering applies to the combined page. The first page's separate seat and room reads returned 42 and 11 rows in 0.115 and 0.061 ms at the median.
- **Controllers.** The parallel join scanned the games table. A merge now combines two ordered batches of at most 100 each. One branch found 30 expired leases among 990 and looked up the games by ID. The other used the existing unfinished-game index to find 750 active games and kept eight without leases. Both branches use the same cursor. The final limit remains 100.
- **Guests.** Explicitly excluding null guest IDs reduced entries read from `game_participants_guest_idx` from 126,001 to 7,995. The unlocked scan still checks retained access. Deletion still rechecks expiry under the guest lock and eligibility under the shared gate. No solo guest data is purged.
- **Model attempts.** Both queries already use `ai_turns_ply_unique` and probe `model_invocations_attempt_unique` 220 times. The revision aggregates the same 242 attempts. The timings give no reason to add another index.

### Foreign key and write cost

Each batch of 32 game deletions fired `room_creation_operations_game_id_games_id_fk` 32 times. With no matching operations, the trigger took 8.044 / 9.224 ms before and 0.384 / 0.419 ms after. With 32 matching operations, it took 9.021 / 9.695 ms before and 0.916 / 0.988 ms after. The latter batch preserves all consumed receipts with null game IDs. Each batch also deleted 640 moves. The separate move-to-turn trigger still took about 7 ms per batch in the representative plans.

The partial B-tree on the 8,000 non-null references occupied 320 KiB after loading. Updating 500 operations added 0.609 ms at the median and raised median WAL from 179,477.5 to 220,305 bytes. This cost is confined to the operation table. Game deletion checks that table even for games with no creation receipt.

These warm, single-client measurements exclude planning, network, commit and lock contention. Rollback restores logical rows but can leave dead tuples. The numbers describe this fixture and do not establish production latency or throughput.

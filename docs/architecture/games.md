# Game commands and AI execution

The [architecture overview](../architecture.md#postgresql-and-drizzle) maps durable records. This contract covers deterministic state, command transactions, AI execution and recovery. See the [provider boundary](providers.md#ai-provider-boundary) for discovery and normalization.

## Game command model

Fastify validates [guest bootstrap](../reference/http-api.md#guest-bootstrap) and [game requests and responses](../reference/http-api.md#shared-game-routes) against shared schemas. The injected [game service](../../apps/api/src/games/service.ts) combines the chess aggregate with database-owned repository interfaces. The database package imports neither chess nor contracts.

Human moves, lifecycle actions and AI turns share [command preparation](../../apps/api/src/games/command-preparation.ts) in the caller's `READ COMMITTED` transaction.

1. Select the [lock order](../architecture.md#transaction-and-lock-order) from the stored mode for human commands. AI execution uses solo scope. Take the shared-room gate for rooms, then lock the requester identity and game. Routing grants no access. Recheck the session and authorize the stored game and seats. Reject disallowed modes and ungated room writes before disclosing conflicts.
2. Check `expectedVersion` and the game-scoped `commandId` across command kinds. A stale or future version or an already accepted ID returns `409 GAME_CONFLICT` with the current authorized snapshot restored under lock. This includes retries after the turn changed or the game ended, even if the payload changed.
3. For a fresh command, [restore the position](#snapshot-reads-and-restoration) and check lifecycle, seat or owner authority, turn and any required controller. Human moves require the current human seat, even for the owner. A pending AI reservation blocks Resume and new AI turns. Other commands cannot reuse the reserved `commandId`. The deterministic engine decides move legality and adjudication.
4. [Commit](../../apps/api/src/games/command-persistence.ts) the receipt, position, result and any move atomically. Each accepted command advances the revision once. Lifecycle actions add no moves. [`game_commands`](../decisions/0007-lifecycle-recovery-and-private-replay.md) enforces unique IDs and revisions per game across command kinds. Release all [slots](rooms.md#shared-room-persistence-and-access) on a terminal transition.

Human moves and lifecycle actions each use one write transaction. Publish room changes only after commit. AI turns have separate [reservation, dispatch and outcome checks](#ai-turns).

Game creation, [room creation and admission](rooms.md#shared-room-persistence-and-access), and [controller acquisition and heartbeats](../reference/http-api.md#arena-controller-api) use their own request identities and retry rules. In particular, a successful join retry can return the existing seat.

### Snapshot reads and restoration

[Game queries](../../apps/api/src/games/queries.ts) read history and revision in one read-only `REPEATABLE READ` transaction. Terminal replay and PGN share the authorized snapshot reader. Reads never change lifecycle, infer browser presence, claim control or interrupt execution.

For reads and commands, [restore the position](../../apps/api/src/games/restoration.ts) from the standard start using the complete ordered UCI history and lifecycle metadata. FEN alone loses repetition history. Check the stored FEN, PGN, result, termination reason and per-move projections against the replay. [Reject inconsistencies](../decisions/0006-guest-owned-game-commands.md#restoration-and-snapshots) without repairing the data.

When [`restoreGame`](../../packages/chess/src/game.ts) rejects a move during replay, its `INVALID_HISTORY` error includes the one-based `ply` of that move. The API discards this detail when it raises `GameIntegrityError`.

Details include private configuration and [viewer capabilities](../reference/http-api.md#game-capabilities) computed from the restored position, participants and any pending AI reservation in the same transaction. Plain snapshots skip the reservation lookup. Capabilities reflect command permissions and supply common room actions. They grant no authority.

### Deterministic domain and core contracts

`@neurochess/chess` wraps pinned `chess.js` 1.4.0 behind an opaque synchronous aggregate. `createGame()` creates the standard position in `configuring`; callers explicitly start it. Commands return either a defensive `ChessSnapshot` or a code-based domain failure, without transport identifiers, clocks, I/O, display text, or engine objects. Only active games expose playable moves. The internal lifecycle reducer handles start, pause, resume, abort, and completion. Trusted `resignHuman(losingColor)` and `recordTechnicalLoss(losingColor)` hooks require the caller to verify seat type, authorization, and retry policy.

`restoreGame({ moves, lifecycle })` requires the complete ordered UCI history and explicit lifecycle metadata. It replays the same internal move/adjudication path without constructing intermediate snapshots; PGN, legal-move lists, and defensive history copies are projected only when a snapshot is requested. It rejects entries after a terminal outcome and lifecycle metadata that contradicts the replay. Paused, aborted, and non-board completion states are preserved. FEN, SAN, legal moves, and identity/commentary-free PGN are derived, never restored from cached strings. PGN's result header and final marker always reflect the domain result. Unfinished games use `*` with a null reason; aborted games use `*` with reason `aborted`.

Repetition uses occurrence counts keyed by the first four fields of the engine's normalized FEN, including legal en passant availability and excluding move counters. Do not substitute `chess.js` 1.4.0's repetition hash: it retains an en passant target when an adjacent pawn is pinned and cannot capture. A regression fixture demonstrates the resulting missed third occurrence. The adapter counts the initial position and every accepted move, rebuilding counts on restoration. The engine's half-move counter supplies the fifty-move threshold; specific predicates are evaluated in the [product-defined order](../product.md#automatic-draw-policy), not through generic `isDraw()` or `isGameOver()`.

`replayPositions(moves)` is a read-only iterator over the standard initial position and accepted prefixes, using the same internal rules and automatic adjudication. It yields FEN, turn and board termination reason without intermediate PGN/history projections, and rejects malformed/illegal moves or entries after a terminal position. Browser analysis consumes it in interruptible batches; it does not expose arbitrary starting positions or replace server command authority.

`@neurochess/contracts` independently defines strict Zod schemas for bootstrap, creation, route parameters, snapshots, move commands and errors. Snapshots add a UUID `gameId` and a nonnegative safe-integer [`version`](../reference/http-api.md#compatibility-and-rollout) to domain data. Move commands contain `gameId`, canonical UCI `move`, `expectedVersion` and UUID `commandId`. Only `GAME_CONFLICT` errors can carry snapshots. Follow the [per-operation retry rules](../reference/frontend-integration.md#game-commands).

The two shared packages remain separate leaves. Their duplicated stable literals, database literals, and snapshot compatibility are checked in the API test suite. Contracts validate wire structure and lifecycle/result combinations, not chess semantics. Arbitrary-FEN fixtures are package-internal, outside production compilation and exports. HTTP orchestration and persistence are consumers of these packages, not dependencies of them.

### AI game configuration

`aiGameConfigurationSchema` describes `ai_vs_ai` and `ai_vs_human` with independent `white` and `black` seats. AI seats contain provider, model ID, and a closed parameter object; human seats contain only their type. Creation assigns the owning guest or account to the single human seat, if present. Identical providers/models are allowed. Credentials, identity IDs, positions, and prompts are never configuration inputs.

`createAi` locks the owner identity and reserves the same [slot](rooms.md#shared-room-persistence-and-access) that `unfinishedGame` checks. Only owners can read AI games. They cannot move or resign for an AI seat. Configuration restoration rejects inconsistent mode, seat or guest/account assignment before any command is accepted.

`games.mode` requires one of `ai_vs_ai`, `ai_vs_human`, or `human_vs_human`. Common game details and history configuration accept all three; AI creation input remains AI-only. AI provider and model ID are typed participant columns, with bounded, closed parameter metadata in `jsonb`. Human seats have null AI fields. Parameter schemas supply structural bounds; provider capability validation and filtering belong at the discovery/inference boundary. See the [migration instructions](../development.md#migrations) and [room persistence contract](rooms.md#shared-room-persistence-and-access).

### AI failure policy and invocation records

[ADR-0010](../decisions/0010-ai-failure-policy-and-invocations.md) retains the reservation fence from [ADR-0009](../decisions/0009-ai-turn-reservations.md) and defines the durable retry budget for the [failure policy](../product.md#failure-policy). Each `ai_turns` row identifies a logical turn by game and next ply, independent of lifecycle revisions. Its invalid-output count survives Pause/Resume and crash recovery. The executor persists a numbered `model_invocations` row before each inference dispatch. A failed discovery records an attempt without inference. Invalid parameters or cancellation between retries commit a pause without another attempt.

`attemptNumber` starts at one and advances for every recorded attempt on that turn, including provider failures and interrupted work. Only attempts with the committed `model_invalid` outcome increment `invalidOutputCount`. The attempt number can therefore exceed three.

The [outcome policy](../../apps/api/src/games/ai-outcome-policy.ts) uses the [classified response](../../apps/api/src/games/ai-turn-outcome.ts), updated invalid-output count and cancellation status.

- **Legal move.** Cancellation or timeout observed during classification turns an otherwise legal response into a provider failure. A later cancellation can still leave the move committed.
- **Invalid output.** Check legality before cancellation. Each committed invalid response counts. Cancellation can stop another retry (`execution_interrupted`). The third invalid output takes precedence and commits a technical loss with an internal `technical_loss` receipt.
- **Provider failure.** Commit a pause under the AI command ID and return the paused snapshot. Another attempt requires explicit Resume or Next move and a fresh versioned command.

`GameService.invocations` returns private [telemetry](providers.md#telemetry-and-cost) separately from the chess snapshot. Full reports require the same ownership and history checks as game reads. A logical turn links all attempts to the accepted move. Failures without a move remain readable. Only accepted commentary is retained. It never enters PGN or model context. Never persist raw responses, prompts, exceptions, credentials or upstream request IDs.

[Conditional telemetry reads](../reference/http-api.md#polling-invocations) recheck session, profile, game access and seats in the same read-only snapshot as the revision and any full report. PostgreSQL computes the revision over the game ID and version, ordered turn identities, invalid counts, accepted plies and attempt identities and outcomes. Measurements and cost become final atomically with the outcome. Any future independent updates to report fields must also invalidate the revision. A match skips move replay and report loading. A mismatch runs the full read.

AI game lifecycle commands call `invalidateAiExecution` to interrupt unfinished attempts and remove the reservation without resetting the logical turn or its budget. A late result can finalize only its own attempt as discarded. It cannot alter a counter or canonical outcome. Unresolved dispatches retain unknown duration and usage. Reports can change without a game revision. Check the visit, game ID and revision before accepting a [report refresh](../reference/frontend-integration.md#telemetry-and-cost). Follow the [display rules](../interaction.md#statistics-and-events).

### AI turns

The browser requests one AI turn at a time through `POST /games/:gameId/ai-turn`. The [executor](../../apps/api/src/games/ai-turn.ts) prepares the model once. Reservation, each attempt's preparation and each outcome use separate `repository.write` transactions. Discovery and inference run outside transactions.

[Reservation](../../apps/api/src/games/ai-turn-reservation.ts) verifies the owner, current AI seat, configuration and live controller, then reserves the expected revision. Competing requests cannot dispatch. The executor builds the [model context](../product.md#model-input) from verified history and resolves the explicit [credential source](identity-and-credentials.md#credential-lifecycle). `ReservedAiExecution` contains no credential.

Discovery validates the selected model and resolves [effective parameters](providers.md#ai-provider-boundary). Attempt preparation and every dispatch, including another catalog page or retry, recheck the owner, both seats' configuration, active participant ID, lifecycle, revision, reservation and lease. The engine at reservation supplies the side to move. These checks compare the stored FEN and PGN with that verified context without replaying moves. Each dispatch also checks the credential source and verifies the exact session, profile and controller deadline after the lookup.

Each [attempt outcome](../../apps/api/src/games/ai-turn-outcome.ts) repeats the game checks, restores full history and uses the engine to validate any candidate UCI move. Apply the [attempt policy](#ai-failure-policy-and-invocation-records) and commit telemetry, counters and any accepted command and position atomically. Clear the response before preparing a retry. A successful first attempt needs two full restorations, at reservation and acceptance. A change to move history alone outside the command protocol is detected at the next full restoration.

The [pause cause](../reference/http-api.md#pause-reason) belongs to the accepted `game_commands` receipt. Write it atomically with the paused position, including a successful single step, a rejected parameter set before inference, or a cancelled retry. The authorized telemetry read looks up only that game's exact revision in the same read transaction. An ordinary recovery fence on an already paused position carries the cause forward. A missing cause for a paused AI game fails the integrity check. Fencing a pending execution records the interruption instead. Later invocation updates cannot rewrite a receipt.

AI HTTP requests cancel provider work when the response connection closes. [Operational deadlines](../../apps/api/src/providers/request-scope.ts) allow 30 seconds for standalone discovery and 180 seconds for a turn including discovery and automatic invalid-output retries. Cancellation or timeout classified as a provider failure pauses play. A disconnect alone cannot establish the [committed outcome](#ai-failure-policy-and-invocation-records). The [browser deadlines](browser.md#http-transport) allow time for the API to persist and acknowledge failure. **Never resend an unconfirmed turn or Step.** Follow [Synchronize and pause](../reference/frontend-integration.md#lost-ai-turn-response).

After rollback or an uncertain outcome, [recovery](../../apps/api/src/games/ai-turn-recovery.ts) uses a separate transaction to finalize eligible late results and mark only the matching surviving reservation `blocked`. A crash or failed cleanup can leave it `in_flight`. Neither state permits automatic redispatch. Accepted AI game commands clear reservations atomically. Reads leave them intact. A committed outcome with a lost acknowledgement remains deduplicated by its receipt. An unresolved dispatch or rollback can still incur a provider charge.

### AI controller presence and recovery

A [heartbeat](../reference/http-api.md#arena-controller-api) with a matching `knownVersion` in the request body acknowledges the locked active or paused revision without restoring the position. It still verifies ownership, seat configuration, session and the matching live lease. Game conflicts restore the complete authorized position first. Follow the [lease and execution checks](../reference/http-api.md#arena-controller-api) before replay. A pending Step permits heartbeat and reacquisition by the current live controller. Successful claims and heartbeats that need a snapshot restore the position before writing the new lease deadline.

The exact session, required profile and controller must remain valid through the final database check after all writes, immediately before returning from the transaction. This applies to controller claims and renewals, ordinary Pause, Resume, AI reservations, attempt preparation and outcomes. PostgreSQL checks the original deadline on renewal and the newly stored lease. A terminal outcome deletes the lease, so its final check uses the deadline read under the game lock in that transaction. Expiry rolls back the write. A received result rejected for expiry follows [late-result recovery](#ai-failure-policy-and-invocation-records).

As specified in [ADR-0011](../decisions/0011-ai-controller-presence-and-step.md), the owning guest or account claims a database controller lease with a page-memory UUID. Heartbeats every three seconds renew a 15-second lease. Expired or replaced controllers cannot dispatch or accept provider outcomes. Every API instance sweeps expired presence at startup and every two seconds. An active game gets a new pause receipt when the lease expires, even before the first claim, or when the lease is missing. Expiry in a paused game writes a receipt only for outstanding execution. Otherwise it just removes the lease. During total API/database downtime the pause is deferred until service returns, while the persisted expiry still fences acceptance.

Each sweep processes at most 100 candidates in update-time and game-ID order. A failed integrity check rolls back only that game. The next pass starts after the last failure and wraps back to the oldest records after a clean pass. Database failures end the pass until the next scheduled sweep.

A versioned, owner-authorized **recovery Pause** without `controllerId` advances the revision even when already paused and revokes any competing controller and outstanding execution. Lease expiry permits a server pause even if unload delivery fails. Neither authorizes another provider call. Follow the [AI re-entry sequence](../reference/frontend-integration.md#return-refresh-or-server-restart) for a [committed visit](browser.md#game-entry). Private rooms [synchronize without Pause](../product.md#recovery-by-mode).

`step: true` requests [one AI turn while paused](../product.md#game-lifecycle). The executor resumes only its reconstructed in-memory aggregate to build legal context and apply the deterministic move. It persists any accepted move and the final paused or terminal position at one revision, without an intermediate active record or playable paused snapshot. Its reservations, failure budgets, and technical-loss policy are identical to those for AI turns during active play.

### Human turns

AI-versus-human setup assigns the owner only to the selected human color and requires a credential only for the opponent. See [AI setup](../interaction.md#ai-setup) for seat changes.

The public match controller uses the shared HTTP move command, board, promotion, and private replay path. It waits on human turns and dispatches one AI turn after an accepted human move. AI White opens when the human chooses Black. The initial board orientation follows the human color. A paused step is available only on an AI turn.

Unacknowledged human moves follow the [uncertain-command rules](browser.md#uncertain-commands). Recovery fences unresolved work with a versioned pause before explicit continuation. Only the human seat has a confirmed resignation action, including paused and off-turn positions; a conflicting revision requires a new decision instead of automatically resubmitting resignation. No room transport is used for this mode.

Human moves use the same authoritative command path without a provider call. For online games, the accepted state is broadcast to both room participants over WebSocket. Reconnecting clients fetch a full snapshot before processing later events.

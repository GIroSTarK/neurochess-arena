# Game commands and AI execution

The [architecture overview](../architecture.md) maps the components and durable records. This contract owns deterministic state, command transactions, AI execution, and recovery; provider wire behavior is separate.

## Game command model

The [game service](../../apps/api/src/games/service.ts) uses shared [command preparation](../../apps/api/src/games/command-preparation.ts) in the caller's transaction. For a human move, lifecycle action or AI turn, follow this order.

1. Resolve the requester and take the [locks](../architecture.md#transaction-and-lock-order) in order, starting with the shared-room gate for rooms, then identity and game. Recheck the session and authorize the stored game and seats. Reject disallowed modes and any room command missing the gate before disclosing conflicts.
2. Check `expectedVersion` and the game-scoped `commandId` across command kinds. A stale or future version or an already accepted ID returns `409 GAME_CONFLICT` with the current authorized snapshot restored under lock. This includes retries after the turn changed or the game ended, even if the payload changed.
3. For a fresh command, restore the position and check lifecycle, seat or owner authority, turn and any required controller. A pending AI reservation blocks Resume and new AI turns. Other commands cannot reuse the reserved `commandId`. The deterministic engine decides move legality and adjudication.
4. Commit the accepted command receipt, position, result, revision and any move atomically. Release all slots on a terminal transition. Human moves and lifecycle actions each use one write transaction. Publish room changes only after commit. AI turns have separate [reservation, dispatch and outcome checks](#ai-turns).

The HTTP routing read uses the immutable Sandbox marker and mode to select identity handling and lock order. Direct human commands look up the mode when needed. AI execution uses solo scope. Routing alone never grants access.

Game creation, [room creation and admission](rooms.md#shared-room-persistence-and-access), and [controller acquisition and heartbeats](../reference/http-api.md#arena-controller-api) use their own request identities and retry rules. In particular, a successful join retry can return the existing seat.

Every details read computes [game capabilities](../reference/http-api.md#game-capabilities) from the authorized restored position, participants and any AI reservation in the same read-only transaction. A plain snapshot read skips the reservation lookup. Capability checks use the same ownership and seat rules as commands and supply the common actions in each room view. Reading them grants no authority, claims no lease and never interrupts execution.

Game queries use the repository's read-only boundary. Terminal replay and PGN share the same authorized snapshot reader.

Reconstruct the chess engine from the ordered, persisted UCI moves starting at the standard initial position. Current FEN alone cannot restore repetition history. Keep FEN, PGN, result, and termination reason consistent with this history; evaluate the [product's automatic draw policy](../product.md#automatic-draw-policy) before allowing another turn.

### Deterministic domain and core contracts

`@neurochess/chess` wraps pinned `chess.js` 1.4.0 behind an opaque synchronous aggregate. `createGame()` creates the standard position in `configuring`; callers explicitly start it. Commands return either a defensive `ChessSnapshot` or a code-based domain failure, without transport identifiers, clocks, I/O, display text, or engine objects. Only active games expose playable moves. The internal lifecycle reducer handles start, pause, resume, abort, and completion. Trusted `resignHuman(losingColor)` and `recordTechnicalLoss(losingColor)` hooks require the caller to verify seat type, authorization, and retry policy.

`restoreGame({ moves, lifecycle })` requires the complete ordered UCI history and explicit lifecycle metadata. It replays the same internal move/adjudication path without constructing intermediate snapshots; PGN, legal-move lists, and defensive history copies are projected only when a snapshot is requested. It rejects entries after a terminal outcome and lifecycle metadata that contradicts the replay. Paused, aborted, and non-board completion states are preserved. FEN, SAN, legal moves, and identity/commentary-free PGN are derived, never restored from cached strings. PGN's result header and final marker always reflect the domain result. Unfinished games use `*` with a null reason; aborted games use `*` with reason `aborted`.

Domain restoration never infers browser presence. On [re-entry to an unfinished game](../product.md#recovery-by-mode), the browser sends a versioned Pause without `controllerId` in both AI modes, even if the game is already paused. In Sandbox it sends Pause only if the game is active. Private rooms synchronize without Pause.

Repetition uses occurrence counts keyed by the first four fields of the engine's normalized FEN, including legal en passant availability and excluding move counters. Do not substitute `chess.js` 1.4.0's repetition hash: it retains an en passant target when an adjacent pawn is pinned and cannot capture. A regression fixture demonstrates the resulting missed third occurrence. The adapter counts the initial position and every accepted move, rebuilding counts on restoration. The engine's half-move counter supplies the fifty-move threshold; specific predicates are evaluated in the [product-defined order](../product.md#automatic-draw-policy), not through generic `isDraw()` or `isGameOver()`.

`replayPositions(moves)` is a read-only iterator over the standard initial position and accepted prefixes, using the same internal rules and automatic adjudication. It yields FEN, turn and board termination reason without intermediate PGN/history projections, and rejects malformed/illegal moves or entries after a terminal position. Browser analysis consumes it in interruptible batches; it does not expose arbitrary starting positions or replace server command authority.

`@neurochess/contracts` independently defines strict Zod schemas for bootstrap, creation, route parameters, snapshots, move commands, and errors. Sandbox HTTP creation accepts only `{}`; it grants no sandbox privilege and does not select a public mode. Snapshots add a UUID `gameId` and nonnegative safe-integer `version` to domain data. Move commands contain `gameId`, canonical UCI `move`, `expectedVersion`, and UUID `commandId`. Follow the [per-operation retry rules](../reference/frontend-integration.md#game-commands). The application layer owns [game version](../reference/http-api.md#compatibility-and-rollout) advancement, atomic writes and deduplication. A `GAME_CONFLICT` error carries the current authorized snapshot for stale or duplicate commands; other errors cannot carry snapshots.

The two shared packages remain separate leaves. Their duplicated stable literals, database literals, and snapshot compatibility are checked in the API test suite. Contracts validate wire structure and lifecycle/result combinations, not chess semantics. Arbitrary-FEN fixtures are package-internal, outside production compilation and exports. HTTP orchestration and persistence are consumers of these packages, not dependencies of them.

### Persisted guest commands

Fastify exposes guest bootstrap, sandbox creation/discovery, snapshots, moves, lifecycle commands, replay, and PGN. Routes validate strict request/response schemas and delegate to injected guest and game services. The game service composes the chess aggregate with database-owned repository interfaces; the database package does not import chess or contracts. The [Sandbox API reference](../reference/http-api.md#sandbox-api) specifies the wire behavior.

PostgreSQL stores normalized `guest_sessions`, `games`, `game_participants`, and `moves`. The server creates an active standard-position game at revision zero, with a human White seat assigned to the owner and an unassigned human Black seat. An internal `is_sandbox` marker and enabled non-production policy are both required for the owner to control both seats. Outside Sandbox, moving requires assignment to the current human seat, even for the game owner. This guest-command path is restricted to Sandbox. AI game creation and room admission use their own authorized configuration paths.

PostgreSQL writes use `READ COMMITTED`. The identity lock precedes the game lock. The `game_commands` table enforces uniqueness of accepted IDs and revisions across command kinds. Each accepted command advances the revision once. Lifecycle actions add no moves. See [ADR-0007](../decisions/0007-lifecycle-recovery-and-private-replay.md) and the [slot and access model](rooms.md#shared-room-persistence-and-access).

Snapshot reads use a read-only `REPEATABLE READ` transaction so history and version come from one database view. The service restores ordered UCI history, checks persisted FEN/PGN and per-move projections, and rejects inconsistencies without repairing data or changing lifecycle. See [ADR-0006](../decisions/0006-guest-owned-game-commands.md) for identity, authority, concurrency, and follow-up boundaries.

### AI game configuration

`aiGameConfigurationSchema` describes `ai_vs_ai` and `ai_vs_human` with independent `white` and `black` seats. AI seats contain provider, model ID, and a closed parameter object; human seats contain only their type. Creation assigns the owning guest or account to the single human seat, if present. Identical providers/models are allowed. Credentials, identity IDs, Sandbox privileges, positions, and prompts are never configuration inputs.

The game service's `createAi`, `details`, and `unfinishedGame` methods create and restore games through identity locks, normalized game-slot reservations, and full-history verification. Details combine the chess snapshot, private configuration and viewer capabilities in one read transaction. Unfinished-game lookups use the [database slot scope](rooms.md#shared-room-persistence-and-access). Guests require an explicit `ordinary` or `sandbox` scope. Account lookups always use `ordinary`. Creation conflicts return only the occupied game's snapshot from that identity and scope. Only owners can read AI games. They cannot move or resign for an AI seat. Configuration restoration rejects inconsistent mode, seat, or guest/account assignment before any command is accepted.

`games.mode` stores the explicit public mode: `ai_vs_ai`, `ai_vs_human`, or `human_vs_human`. Common game details and history configuration accept all three; AI creation input remains AI-only. The database requires a null mode exactly when `is_sandbox` is true. Only the owning guest can access Sandbox while it is enabled. AI provider and model ID are typed participant columns, with bounded, closed parameter metadata in `jsonb`. Human seats have null AI fields. Parameter schemas supply structural bounds; provider capability validation and filtering belong at the discovery/inference boundary. See the [migration instructions](../development.md#migrations) and [room persistence contract](rooms.md#shared-room-persistence-and-access).

### AI failure policy and invocation records

[ADR-0010](../decisions/0010-ai-failure-policy-and-invocations.md) retains the reservation fence from [ADR-0009](../decisions/0009-ai-turn-reservations.md) and defines the durable retry budget for the [failure policy](../product.md#failure-policy). Each `ai_turns` row identifies a logical turn by game and next ply, independent of lifecycle revisions. Its invalid-output count survives Pause/Resume and crash recovery. After discovery, the executor persists a numbered `model_invocations` row before each inference dispatch. A failed discovery can itself produce a failure record without inference.

`attemptNumber` starts at one and advances for every recorded attempt on that turn, including provider failures and interrupted work. Only attempts with the committed `model_invalid` outcome increment `invalidOutputCount`. The attempt number can therefore exceed three.

The executor rechecks authority, seat configuration, revision, and reservation at each dispatch and outcome. Exhausting the invalid-output budget commits the trusted domain technical loss and an internal `technical_loss` command receipt. Provider failures commit a pause under the AI command ID and return the paused snapshot. Both outcomes and successful moves commit their required attempt, counter, and command records atomically. Explicit Resume or Next move and a fresh versioned command authorize another attempt on the same logical turn.

`games/ai-turn.ts` reserves the execution, prepares the model once and runs the same begin → dispatch → commit sequence for every attempt. Reservation, attempt preparation and outcome each have a separate `repository.write` transaction. A failed discovery produces an attempt without inference. Invalid parameters or cancellation between retries commit a pause without creating another attempt.

`ai-turn-reservation.ts` checks the seat, configuration, revision and controller. Its `ReservedAiExecution` contains no credential. `ai-turn-outcome.ts` classifies legality and cancellation, projects telemetry and commits the outcome. The executor clears the received response before preparing a retry. On an uncertain outcome, `ai-turn-recovery.ts` runs in a separate transaction to finalize eligible late results and block only the matching reservation.

The pure `games/ai-outcome-policy.ts` receives a `ClassifiedAiResponse` and selects `retry`, `move`, `pause`, or `technicalLoss` after the current invalid-count write; a third invalid takes precedence over cancellation. `games/command-persistence.ts` writes the accepted receipt and position on that same transaction. Database `invalidateAiExecution` interrupts unfinished attempts and removes the reservation without deleting the logical turn or resetting its budget.

`GameService.invocations` exposes private normalized records in a read-only transaction after the same ownership and full-history checks as game reads. Records include the exact parameters supplied to the adapter, service-measured duration, independently nullable reported usage, safe enumerated failure causes, and accepted commentary. A logical turn links all its attempts to the accepted move; failures without a move remain readable. Invocation reads are separate from chess snapshots, and operational metadata may change without a game revision. Commentary never enters PGN or model context. Raw responses, prompts, exceptions, credentials, and upstream request IDs are not persisted.

[Conditional telemetry reads](../reference/http-api.md#polling-invocations) recheck session, profile, game access and seats in the same read-only snapshot as the revision and any full report. PostgreSQL computes the revision over the game ID and version, ordered turn identities, invalid counts, accepted plies and attempt identities and outcomes. Measurements and cost become final atomically with the outcome. Any future independent updates to report fields must also invalidate the revision. A match skips move replay and report loading. A mismatch runs the full read.

Lifecycle commands interrupt unfinished attempts while invalidating reservations. A late result can finalize only its own attempt as discarded. It cannot alter a counter or canonical outcome. Unresolved dispatches retain unknown duration and usage. The browser refreshes private details during unfinished games and on explicit refresh, including after completion. Lifetime, game ID and revision fence late reads. See the [telemetry accounting rules](providers.md#telemetry-and-cost) and [commentary and telemetry display rules](../interaction.md#game-screens).

### AI turns

The browser requests one AI turn at a time through `POST /games/:gameId/ai-turn`. The API authorizes the owner, checks the current AI seat and live controller, and reserves the expected revision. A competing request cannot dispatch while that reservation exists. The executor builds the [model context](../product.md#model-input) from verified history and resolves the explicitly supplied [credential source](identity-and-credentials.md#credential-lifecycle).

Discovery validates the selected model and resolves [effective parameters](providers.md#ai-provider-boundary). Attempt preparation and every dispatch, including another catalog page or retry, recheck the owner, both seats' configuration, active participant ID, lifecycle, revision, reservation and lease. The engine at reservation supplies the side to move. These checks compare the stored FEN and PGN with that verified context without replaying moves. Each dispatch also checks the credential source and verifies the exact session, profile and controller deadline after the lookup. Discovery and inference run outside database transactions.

Every attempt outcome repeats the game checks and restores the full history before committing. The engine validates the normalized UCI move. The [attempt policy](#ai-failure-policy-and-invocation-records) determines whether to retry, pause, complete or advance the game. A successful first attempt therefore needs two full restorations, one at reservation and one at acceptance. A change to move history alone outside the command protocol is detected at the next full restoration.

The turn response is a `GameSnapshot`. `GET /games/:gameId/invocations` supplies telemetry separately, including changes without a new revision. WebSockets synchronize private human rooms only.

The [pause cause](../reference/http-api.md#pause-reason) belongs to the accepted `game_commands` receipt. Write it atomically with the paused position, including a successful single step, a rejected parameter set before inference, or a cancelled retry. The authorized telemetry read looks up only that game's exact revision in the same read transaction. An ordinary recovery fence on an already paused position carries the cause forward. A missing cause for a paused AI game fails the integrity check. Fencing a pending execution records the interruption instead. Later invocation updates cannot rewrite a receipt.

AI HTTP requests cancel provider work when the response connection closes. Discovery has a 30-second operational deadline; a turn, including discovery and automatic invalid-output retries, has a 180-second deadline. A dispatched turn's cancellation or timeout follows the provider-pause policy, never a chess loss. The [browser deadlines](browser.md#http-transport) allow time for the API to persist and acknowledge an operational failure. An uncertain response still requires authorized synchronization and explicit recovery; a lost response cannot prove that no move committed. These deadlines are transport safeguards, not chess clocks.

Uncertain execution is different: if the outcome transaction rolls back or execution fails without a committed outcome, cleanup marks the matching surviving reservation `blocked`; a process crash or failed cleanup can leave it `in_flight`. Neither state expires into automatic redispatch. Explicit owner-authorized Pause advances the revision and invalidates the reservation before explicit continuation can authorize a new call. Accepted AI game commands clear reservations atomically. Reads leave them intact. A committed outcome with a lost acknowledgement remains deduplicated by its command receipt. Expired controller presence also authorizes a server pause, never another provider call. An unresolved dispatch or rollback can still incur a provider charge.

### AI controller presence and recovery

A [heartbeat](../reference/http-api.md#arena-controller-api) with a matching `knownVersion` in the request body acknowledges the locked active or paused revision without restoring the position. It still verifies ownership, seat configuration, session and the matching live lease. Game conflicts restore the complete authorized position first. Otherwise check the lease and any pending step before replay. Successful claims and heartbeats that need a snapshot restore the position before writing the new lease deadline.

The exact session, required profile and controller must remain valid through the final database check after all writes, immediately before returning from the transaction. This applies to controller claims and renewals, Resume, AI reservations, attempt preparation and outcomes. PostgreSQL checks the original deadline on renewal and the newly stored lease. A terminal outcome deletes the lease, so its final check uses the deadline read under the game lock in that transaction. Expiry rolls back the write. A received result rejected for expiry follows [late-result recovery](#ai-failure-policy-and-invocation-records).

As specified in [ADR-0011](../decisions/0011-ai-controller-presence-and-step.md), the owning guest or account claims a database controller lease with a page-memory UUID. Three-second heartbeats renew a 15-second lease; expired or replaced controllers cannot dispatch or accept provider outcomes. Every API instance sweeps expired presence at startup and every two seconds, committing an authoritative pause under the existing lock/receipt machinery. Initial unclaimed games also expire. During total API/database downtime the pause is deferred until service returns, while the persisted expiry still fences acceptance.

Each sweep processes at most 100 candidates in update-time and game-ID order. A failed integrity check rolls back only that game. The next pass starts after the last failure and wraps back to the oldest records after a clean pass. Database failures end the pass until the next scheduled sweep.

On re-entry to an unfinished **AI game** at `/games/<uuid>`, the committed browser view sends a versioned Pause without `controllerId` after the authorized read. This advances the revision even if already paused and revokes any competing controller and outstanding execution. The lease enforces absence even when unload delivery fails. Apply [explicit recovery](../product.md#recovery-by-mode) under the [browser's lifetime rules](browser.md#browser-routing).

`step: true` requests [one AI turn while paused](../product.md#game-lifecycle). The executor resumes only its reconstructed in-memory aggregate to build legal context and apply the deterministic move. It persists any accepted move and the final paused or terminal position at one revision, without an intermediate active record or playable paused snapshot. Its reservations, failure budgets, and technical-loss policy are identical to those for AI turns during active play.

### Human turns

AI-versus-human setup assigns the owner only to the selected human color and requires a credential only for the opponent. See [AI setup](../interaction.md#ai-setup) for seat changes.

The public match controller uses the shared HTTP move command, board, promotion, and private replay path. It waits on human turns and dispatches one AI turn after an accepted human move. AI White opens when the human chooses Black. The initial board orientation follows the human color. A paused step is available only on an AI turn.

Unacknowledged human moves follow the [uncertain-command rules](browser.md#uncertain-commands). Recovery fences unresolved work with a versioned pause before explicit continuation. Only the human seat has a confirmed resignation action, including paused and off-turn positions; a conflicting revision requires a new decision instead of automatically resubmitting resignation. No room transport is used for this mode.

Human moves use the same authoritative command path without a provider call. For online games, the accepted state is broadcast to both room participants over WebSocket. Reconnecting clients fetch a full snapshot before processing later events.

### Local development sandbox

The [development Sandbox](../product.md#development-sandbox) lets one guest session control White and Black in turn. Its API uses the shared command service, PostgreSQL persistence and chess rules independently of the [optional screen](../reference/browser.md#sandbox-ui).

- Enable the sandbox explicitly on the server in local development or tests; keep it disabled by default. Production configuration must reject attempts to enable it. Hiding a frontend route is insufficient.
- Mark sandbox games internally when the server creates them. Only their owning guest session receives authority over both seats. Clients cannot grant themselves this capability or apply it to games in the public modes. Production game access must reject Sandbox authority.
- Preserve every lifecycle, turn, legality, version, and atomic persistence check. Both-seat control never permits moving out of turn or changing an accepted position.
- Keep sandbox records in the development/test database. The sandbox creates no room, invitation, join flow, public spectator access, or additional public mode.
- Start each sandbox game from the standard position. Special FEN positions are allowed only as internal test fixtures, never through a game-creation API.

Apply the [guest identity policy](identity-and-credentials.md#guest-sessions-and-identity-precedence) and [Sandbox lifecycle](../product.md#development-sandbox). If included, the [Sandbox client](browser.md#sandbox-web-client) owns recovery, reconciliation and export.

# Architecture

**[Product](product.md) · [Subsystems](#components) · [Data](#postgresql-and-drizzle) · [Authority](#authority-boundaries) · [Locks](#transaction-and-lock-order) · [Decisions](decisions/README.md) · [Roadmap](roadmap.md)**

The design connects a static React client to one Fastify process backed by PostgreSQL. The server's deterministic chess engine decides legal moves, positions and results. See [Phase 6](roadmap.md#phase-6--frontend-redesign) for web and test availability.

## System context

```mermaid
flowchart LR
    U["User browser"]
    W["React and Vite web app"]
    S["Stockfish Web Worker"]
    A["Fastify API and WebSocket server"]
    D[("PostgreSQL")]
    P["AI provider APIs"]
    O["Google, GitHub and email services"]

    U --> W
    W <--> |"HTTPS and WebSocket"| A
    W <--> |"Position analysis"| S
    A <--> D
    A <--> |"User-authorized requests"| P
    A <--> |"Authentication flows"| O
```

Only the API calls AI providers. A [live browser controller](architecture/games.md#ai-controller-presence-and-recovery) requests each AI turn. The API has no background inference queue. It supplies legal moves and validates the model's choice. Private Stockfish evaluations stay outside gameplay decisions and model input.

## Repository shape

```text
apps/
  web/          Pages, UI, client state, WebSocket client, Stockfish worker
  api/          HTTP API, WebSocket server, auth, game orchestration, providers
packages/
  chess/        Domain types and deterministic chess helpers
  client/       Typed HTTP and WebSocket operations for browser and headless consumers
  contracts/    Runtime schemas and shared transport types
  database/     Drizzle schema, migrations, repositories
  config/       Shared TypeScript, lint, and test configuration
test/           Shared test infrastructure, API contract and browser tests
test-fixtures/  Dependency boundary examples and a Node.js consumer of the typed client
scripts/        Repository checks and smoke tests
vendor/
  stockfish/    Engine sources, notices, license and profile manifests
docs/           Product, architecture, roadmap, and ADRs
```

Use [workspace entry points](development.md#dependency-direction) and follow the [browser import rules](architecture/browser.md#module-dependency-checks). Repositories, provider adapters and saved credentials stay server-side.

## Components

| Component                                    | Responsibility                                                                                         | Detailed contract                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| React/Vite web app                           | Route entry, identity observation, page-memory keys, complete snapshots, accessible controls, replay   | [Browser architecture](architecture/browser.md)                      |
| Deterministic chess package and game service | Legal moves/results, versioned commands, persistence, AI reservations and controller recovery          | [Game commands and AI execution](architecture/games.md)              |
| Auth, profile, and credential services       | Server-derived principals, exact-session authorization, encrypted saved keys, private history/deletion | [Identity and credentials](architecture/identity-and-credentials.md) |
| Provider adapters and pricing                | Credential-scoped discovery/inference, normalized outcomes, invocation metadata and stored estimates   | [Providers and telemetry](architecture/providers.md)                 |
| Room service and realtime transport          | Admission, participant slots/access, HTTP commands, authorized socket snapshots/presence               | [Private rooms](architecture/rooms.md)                               |
| Stockfish worker and analysis API            | Bounded browser computation and independent account/game/ply samples                                   | [Analysis](architecture/analysis.md)                                 |

### Fastify API

| Path                                                                           | Responsibility                                                                                                               |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/app.ts`, `apps/api/src/server.ts`                                | API composition, startup, and service lifetimes                                                                              |
| `apps/api/src/background/`                                                     | Scheduling and shutdown of AI controller expiration and shared room cleanup                                                  |
| `apps/api/src/auth/`                                                           | Better Auth integration, email/OAuth flows, and account-deletion entry point                                                 |
| `apps/api/src/profiles/`                                                       | Usernames, avatar metadata, and profile settings                                                                             |
| `apps/api/src/identity/`, `apps/api/src/guests/`                               | Server-derived principals, validity/locking, and guest sessions                                                              |
| `apps/api/src/credentials/`                                                    | Request-scoped provider access and encrypted saved credentials                                                               |
| `apps/api/src/providers/`                                                      | Provider adapters, standalone model-discovery service/routes, normalization, and request cancellation                        |
| `apps/api/src/games/`                                                          | Game commands/reads, AI execution and controller presence, history ownership/deletion, account game cleanup, replay, and PGN |
| `apps/api/src/rooms/`                                                          | Invitations, admission, membership, and room lifecycle                                                                       |
| `apps/api/src/realtime/`                                                       | Human-room WebSocket authentication, presence, synchronization, events, and connection registry                              |
| `apps/api/src/analysis/`, `apps/api/src/pricing/`                              | Private Stockfish samples and provider cost estimates, respectively                                                          |
| `apps/api/src/limits/`, `apps/api/src/monitoring/`, `apps/api/src/operations/` | Request budgets, operational health/metrics, and reconciliation CLI                                                          |
| `packages/chess/src/`                                                          | Deterministic position, legality, and result authority used by the API                                                       |

Game services receive a [credential-free principal](decisions/0012-server-derived-principals-and-account-lifecycle.md). The `guests` module handles guest tokens and cookies.

The [model service](../apps/api/src/providers/model-service.ts) authorizes standalone discovery. The [AI executor](architecture/games.md#ai-turns) handles discovery and parameter selection during a turn. [API composition](../apps/api/src/server.ts) shares adapters, guest service, credential cipher and monitoring across both paths.

### PostgreSQL and Drizzle

PostgreSQL holds the durable state. Use [stable Drizzle](decisions/0001-typescript-monorepo-and-data-stack.md) for the [typed schema](../packages/database/src/schema/index.ts) and Drizzle Kit for [reviewed migrations](development.md#migrations).

| Records                                  | Responsibility and authority                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Better Auth tables; `profiles`           | Accounts, login methods, sessions, verification/rate-limit records; username/avatar preferences do not identify a game owner |
| `guest_sessions`                         | Token digest, internal guest identity, last activity and access expiry                                                       |
| `provider_credentials`                   | Owner/provider-scoped authenticated ciphertext and masked metadata; no plaintext storage                                     |
| `games`, `game_participants`             | Mode, lifecycle/result, cached FEN/PGN, version and ownership; independent human/AI seat configuration                       |
| `moves`, `game_commands`                 | Canonical ordered UCI history and projections; accepted game-scoped command IDs/revisions                                    |
| `game_slots`                             | One unfinished-game slot per account or guest session across all modes                                                       |
| `ai_turns`, `model_invocations`          | Logical next-ply invalid-output budgets; numbered attempts, effective parameters, safe outcomes, usage and price provenance  |
| `ai_turn_reservations`, `ai_controllers` | One execution fence and one browser-presence lease per AI game; neither stores a credential                                  |
| `rooms`, `room_creation_operations`      | Waiting/joined admission and invitation digests; bounded account creation-retry records that survive result deletion         |
| `room_history_access`                    | Independent account entitlement to terminal shared history, separate from ownership and seats                                |
| `game_analysis_samples`                  | Private account/game/ply evaluations and verified analysis provenance; no chess authority                                    |

These relationships describe storage. See [authority boundaries](#authority-boundaries) for access decisions.

```mermaid
erDiagram
    games ||--o{ game_participants : seats
    games ||--o{ moves : history
    games ||--o{ game_commands : receipts
    games ||--o{ game_slots : reservations
    games ||--o{ ai_turns : logical_turns
    ai_turns ||--o{ model_invocations : attempts
    games ||--o| ai_turn_reservations : execution_fence
    games ||--o| ai_controllers : presence_lease
    games ||--o| rooms : admission
    games ||--o{ room_history_access : retained_access
    games ||--o{ game_analysis_samples : private_samples
```

Keep stable fields in typed columns. Reserve `jsonb` for bounded provider-specific parameters, usage, billing metadata and rates. Never store provider keys in JSON. Participants and invocations share a [parameter predicate](../packages/database/src/schema/ai-parameters.ts) with [table-specific constraints](../packages/database/src/schema/games.ts).

Each solo game has one guest or account owner. An identity may occupy one human seat per game. Each human seat has at most one identity and AI seats have none. [Slots](architecture/rooms.md#shared-room-persistence-and-access) enforce the [unfinished-game limit](product.md#game-lifecycle) for both owners and joined players.

[Account deletion](architecture/identity-and-credentials.md#account-deletion) explicitly removes solo games and applies [shared retention](product.md#shared-room-retention). Account foreign keys must never cascade into games. Only terminal human rooms may lose their owner.

## Authority boundaries

| Decision                     | Authority                                                                        | Boundary                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Position, legal move, result | Server deterministic aggregate reconstructed from complete UCI history           | Neither LLM output nor Stockfish evaluation can authorize a move/result                   |
| Request identity             | Verified account session or guest cookie resolved by the API                     | Expected-account headers/socket fields reject mismatches; they never grant authority      |
| Human move/resignation       | Current assigned human seat plus valid version/lifecycle                         | Ownership alone does not authorize playing an AI or opponent seat                         |
| AI execution                 | Owner, current AI seat, exact session, revision, reservation and live controller | Saved credentials authorize provider access only; no automatic takeover after uncertainty |
| Room administration          | Account owner and room lifecycle                                                 | Invitations admit one participant; they grant no preview or spectator access              |
| Terminal shared reads        | Remaining account retained access or original valid guest participation          | Owner/seat references cannot restore deleted account access                               |
| Analysis                     | Authorized viewer's own sample and verified history prefix                       | Scores remain untrusted display data and never enter model context                        |

The [game command model](architecture/games.md#game-command-model) defines restoration, conflict checks and atomic receipts. [Identity rules](architecture/identity-and-credentials.md) govern session checks and key access. [Room rules](architecture/rooms.md#shared-room-persistence-and-access) distinguish membership, ownership and retained access.

## Transaction and lock order

The API authorizes reads within the [game repository's](../packages/database/src/game-repository.ts) read-only `REPEATABLE READ` snapshot. Writes use `READ COMMITTED`. All helpers share the caller's transaction and connection. Only [write transactions](../apps/api/src/games/transactions.ts) expose credential lookup so it shares the authorization locks.

```mermaid
flowchart LR
    S["Solo AI write"] --> I["Requester identity row"] --> G["Game row"] --> D["Dependent records"]
    R["Room write / account history deletion / account deletion"] --> Gate["Shared-room advisory gate"] --> RI["Requester identity row"] --> RG["Shared game rows in UUID order"] --> RD["Slots, access, receipts and dependent records"]
    C["Guest-bound terminal room cleanup"] --> CleanupGate["Same shared-room advisory gate"] --> GI["One guest row"] --> GG["Eligible shared game rows in UUID order"]
```

Follow the [shared-room write protocol](architecture/rooms.md#shared-room-write-order). Never acquire the gate after an identity or game lock, or a peer identity lock after locking the requester or game.

For [history and account deletion](architecture/identity-and-credentials.md#private-history-and-account-deletion), take the gate before the requester account lock even for solo history. Bulk deletion handles solo games separately after shared rooms. The account lock serializes solo writes without UUID ordering across modes.

Account-only writes lock the account before dependent auth, profile or credential rows. [Analysis writes](architecture/analysis.md#private-persistence-and-replacement) lock samples after the game. Recheck the exact session, required profile and deadlines after waits and before commit. Cleanup uses stored identity and cannot renew a session or call a provider.

Keep provider calls, SMTP delivery and socket publication outside write transactions. Publish only committed changes. [AI outcomes](architecture/games.md#ai-turns) must pass all execution checks. Never resend [uncertain inference](reference/frontend-integration.md#lost-ai-turn-response).

## API shape

Use [HTTP](reference/http-api.md) for all commands, AI execution and telemetry. Only private human rooms use [authenticated WebSockets](reference/http-api.md#private-room-websocket-protocol) for snapshots, committed updates and presence.

Fastify validates requests and serializes explicit responses at the boundary. Domain services stay independent of Fastify requests. The [private OpenAPI document](reference/http-api.md#private-openapi-document) covers HTTP. Versioned WebSocket schemas live alongside HTTP contracts in `packages/contracts`.

## Verification strategy

Follow the [contributor baseline](development.md#verification) and [testing guide](reference/testing.md) for database, transport and browser acceptance. Check [chess restoration](development.md#chess-domain-development) independently of transport. Use controlled providers in the default suite. [Live provider checks](reference/testing.md#release-acceptance) require separate authorization.

## Runtime constraints

One Fastify process owns HTTP and WebSocket traffic. Stop the old owner before starting a replacement. Multiple owners would require shared event delivery or connection routing and a new architecture decision.

`buildApp` starts [controller expiration](architecture/games.md#ai-controller-presence-and-recovery) and [shared room cleanup](architecture/rooms.md#shared-room-write-order) together at readiness and waits for both initial passes. Each task skips ticks while its previous pass is running. Shutdown clears both timers before draining connections and waits for running passes before the database closes.

After a database restore, [reconcile private data](architecture/identity-and-credentials.md#reconciling-restored-data) before allowing access.

Follow the [environment contract](development.md#environment-contract), [runtime limits and security requirements](reference/runtime.md) and [browser hosting contract](reference/browser.md#hosting-and-build-checks).

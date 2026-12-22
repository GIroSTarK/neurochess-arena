# Browser architecture

**Status:** Requirements for the [Phase 6](../roadmap.md#phase-6--frontend-redesign) frontend. Its structure is not designed yet. The architecture step adds the design here before implementation starts.

The [architecture overview](../architecture.md) defines system boundaries. This contract owns the structure of the web app, routing, browser lifetimes and state ownership. Server authority remains in the game and identity contracts. [ADR-0024](../decisions/0024-frontend-rewrite.md) selects the tools. The previous frontend's version of this contract is in Git history at commit `67b790a`.

## Web application

Responsibilities:

- render the arena UI on desktop and mobile;
- collect provider/model/parameter configuration;
- hold session-only provider keys in memory;
- initiate exactly one AI turn at a time;
- maintain HTTP and WebSocket session state;
- run Stockfish analysis in a Web Worker without blocking rendering;
- send display-only evaluation results to the API for saved games;
- localize all user-facing text.

The client is not authoritative for legal moves, game results, authorization, participant identity, or room state.

## What the architecture step decides

- Module boundaries, public interfaces and dependency directions, with the `dependency-cruiser.config.mjs` rules that check them.
- The TanStack Router route tree, with the access check, reads and code splitting of each route.
- Which state lives in Query, Zustand, React and isolated page memory.
- The lifecycle of AI and room sessions, from entry through recovery to departure.

The sections below are fixed inputs. They come from the product, the API and ADR-0024. The design has to satisfy them and can change how they are divided between modules.

## Agreed responsibilities

| Part         | Responsibility                                                                                                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User session | Observes the account and session generation. Binds the client and the private cache to the current identity.                                                                                                                                                   |
| Router       | Selects the page, checks access and starts reads. Shares query options with components and keeps no second copy of a private resource in route data.                                                                                                           |
| Query        | Owns freshness and reuse of page data. Removes private data on deletion, sign-out, identity change or access loss, because marking it stale is not enough. Rejects late responses.                                                                             |
| Game session | Sends AI turns one at a time and keeps control of the tab. Handles Pause and Stop separately and schedules polling and recovery.                                                                                                                               |
| Zustand      | Publishes the accepted position and execution state. The board, controls and panels subscribe narrowly, so a telemetry update never replays a piece's movement.                                                                                                |
| UI           | Passes on the user's intent. Next move needs the current `capabilities.canStep`, ready keys, no unresolved operation and a suitable recovery state. The session secures control of the tab before sending. Availability can change without a new game version. |
| Board        | Receives the position, legal moves and orientation as properties. Keeps the accepted position until the server answers.                                                                                                                                        |

Rendering, window focus, route preloading and cache refetching never start a command.

These rules apply across the parts:

- **Modules.** A feature exposes a public interface. Other features never import its internal files.
- **Secrets.** Raw provider keys live only in isolated page memory. Keep them out of Zustand, query and mutation caches, DevTools, URLs, logs, diagnostics and storage. Saved-key metadata is not a secret and follows the [credential rules](identity-and-credentials.md#credential-lifecycle). The same key owner continues from a confirmed Start into the game, and leaving the page ends it.
- **Telemetry.** Pass the original report object of the same client instance to `games.pollInvocations`, because the client [ties the revision to that object](../reference/frontend-integration.md#telemetry-and-cost). Use the public presentation functions for panels. Totals for the whole game do not depend on the selected ply.
- **Uncertain results.** After a lost reply to an AI turn or Next move in an open game, stop scheduling and heartbeats. Reconcile and pause only when the user chooses **Synchronize and pause**. After a lost reply to Start, check `games.unfinished()`. Never repeat these operations automatically. The [recovery matrix](../reference/frontend-integration.md#reconciliation-and-retries) covers every operation.
- **Private rooms.** Send commands over HTTP and receive synchronization and presence over WebSocket. After a reconnect, wait for the full snapshot of the current connection. Access loss stops reconnecting and clears private state. Follow the [room protocol](../reference/frontend-integration.md#private-human-versus-human).
- **Analysis.** Stockfish runs in its own worker under the [current profile](analysis.md#engine-and-analysis-profile). A score never decides a result or reaches a model. In replay the position, commentary and score share one selected ply.

## Identity lifetimes

Observe the session as the [identity contract](identity-and-credentials.md#authentication-and-guest-sessions) requires. A new sign-in is a new authority, even to the same account. A renewed expiry or a profile refresh keeps the current one.

- When the authority changes, end everything private that belongs to the old one at once: requests, sockets, timers, keys, caches and visible screens. Do not wait for the next identity to resolve.
- A late response from the old authority cannot restore any of it.
- Pages that need no identity, such as Page unavailable and the enabled Sandbox, never start session observation.
- Sign-out, profile changes and account deletion carry the displayed account, so a replaced identity rejects them. Cancellation never proves that the server did not commit.

Only the non-secret `neurochess.account-intent` marker reaches browser storage.

## Browser routing

[ADR-0017](../decisions/0017-data-router-and-canonical-game-paths.md) fixes the canonical paths and lifetime boundaries. The app is a static client without server rendering. The [route reference](../reference/browser.md#browser-routes) owns the paths, parameter validation and history semantics.

- An accepted Start changes the address while the same session keeps its page-memory keys, without another entry read or recovery pause.
- Leaving a game ends its session at once, even while the destination is still loading. A canceled departure does not restart it and needs explicit recovery.
- Validate URL parameters before any request. Invalid targets show Page unavailable without starting identity observation.
- Remove auth fragments, callback fields and room invitations from the address before the router reads it. Keep them only in page memory. Destroy a reset token on success, departure or pagehide, and follow the [invitation policy](../product.md#invitations-and-entry).
- Use router navigation for internal links. OAuth departure to a validated URL, fatal reload, native hash focus and file delivery remain browser operations.
- Route errors show only localized, bounded copy. A fatal module or render failure offers reload and working navigation.

An explicit page change focuses the main content. An accepted Start keeps [board focus](../interaction.md#focus-during-commands). Recovery and routine updates move neither focus nor scroll. Back and Forward restore scroll positions held in memory, without storing private paths.

### Game entry

`/` looks for an unfinished game. `/games/:gameId` reads its private details. The authorized server mode in that response selects the AI game or the human room. Entry reads never bootstrap a guest or issue a gameplay command.

Opening an unfinished AI game sends one versioned recovery pause. It is the only command that opening a page may send. It starts after the page has committed, never from a route loader or a preload. React StrictMode replays effects in development, so the first cleanup must cancel the work before the pause is sent. A room synchronizes [over its socket](rooms.md#browser-room-reconnection) instead. A terminal game loads replay and telemetry without credentials or control.

A repeated entry read cannot restart recovery, replace a newer accepted snapshot or reset keys. A fresh access denial clears the private view. A page restored from the back/forward cache observes identity again and recovers by mode.

## HTTP transport

The [shared HTTP transport](../../packages/client/src/transport/http.ts) validates JSON, sends credentialed no-store requests with `referrerPolicy: "no-referrer"` and ties cancellation to the caller and applicable identity lifetime. Its [failure policy](../reference/http-api.md#failure-handling) distinguishes transport uncertainty, API rejections and provider results. The browser reserves `kind: "api"` for validated server rejections. Local account and credential checks use `local` and cancellation uses `cancelled`. The browser retains only validated codes, status, process-local request IDs, cooldowns and authorized conflict snapshots. Server message fields and exception text never enter the UI.

Sandbox and account requests use ten seconds. Credential transport starts its ten-second budget after identity verification. AI discovery uses 35 seconds and turns 190 seconds, allowing for the [server deadlines](games.md#ai-turns) and outcome persistence. The transport deadline ends after reading the response body. Caller or lifetime cancellation interrupts the wait for either identity check. [Verification failures](../reference/frontend-integration.md#reconciliation-and-retries) distinguish a request that never left the client from a withheld response. An uncertain AI request requires explicit recovery. Clients never automatically retry failed AI turns.

The [client identity module](../../packages/client/src/identity.ts) defines the request context. Sandbox and AI clients implement the shared `GameCommandApi`. The [client validator](../../packages/client/src/game-validation.ts) checks snapshots, replay positions and PGN game identity. The FEN presentation parser checks display syntax without generating moves or adjudicating games.

## AI game session

The session holds complete accepted snapshots, page-memory credentials and one unresolved inference at a time. It never advances the board speculatively. Pause, Stop and human resignation do not wait for a running AI turn, and an accepted one invalidates it. The speed setting delays the next AI request after the previous complete response. AI seats remain read-only to human commands.

A new game is already active, so an accepted Start begins continuous play without Resume. From a paused game, Resume sends one lifecycle command before continuous play. Next move requests one eligible AI turn with `step: true`.

A lost acknowledgement blocks dispatch until synchronization and a versioned pause establish a safe revision. On `GAME_CONFLICT` the client adopts the authorized snapshot and retires the rejected command. A new Stop or resignation requires fresh confirmation.

Only explicit recovery can issue a new Pause against a later revision. It retries an unresolved Pause verbatim at the same revision, then sends a controller-free Pause if the ordinary Pause succeeded or conflicted. Recovery stops on a terminal snapshot or after three attempts. After three conflicts the next Pause requires an explicit retry.

Published state never contains raw credentials. A revision change drops replay and export data of the old revision and keeps telemetry until its next read. Ending the session clears all private state together.

The [AI rematch](../product.md#ai-rematch) hands a one-use configuration draft to setup, which checks it against a new catalog for each seat. Entry errors or an existing unfinished game take priority over the draft.

Setup and gameplay treat `PROFILE_REQUIRED` as access loss. Cancel pending work and clear page-owned credentials and private data. Late responses cannot restore them. Account identity resolution still owns the onboarding flow.

## Uncertain commands

These rules cover human moves and lifecycle commands in AI versus human games and in Sandbox. Only `legalMoves` supplies selectable sources, destinations and promotion suffixes. Accept one creation, move or lifecycle command at a time, even before React renders the pending state. Commands use the actual snapshot revision and a fresh UUID. Responses must belong to the current game and request and never return to an older revision.

- Creation conflicts recover the authorized game paused. Command conflicts replace the complete snapshot and invalidate stale selection/promotion without automatically repeating a user command.
- Rejected moves synchronize with an authorized GET before permitting another move. A failed synchronization keeps the board inspectable and movement blocked.
- Network, timeout, server, or malformed-response failures retain the original command and fetch the authorized snapshot. An unchanged revision cannot prove that the original request will not commit; new moves remain blocked. Explicit retry reuses the identical UUID, revision, and UCI. A newer revision makes that old command unable to commit, so the returned position can be adopted safely.
- Access failures on loaded games clear the snapshot and require explicit action before another guest bootstrap. No game state is persisted in browser storage.

## Sandbox web client

The development Sandbox stays outside account observation and has its own guest identity. The [environment contract](../development.md#environment-contract) defines `SANDBOX_ENABLED`, which controls navigation, screen mounting and a build-time import boundary. Disabled builds omit the Sandbox client. Enabled builds load it on demand. API authorization remains authoritative. One Sandbox adapter declares its endpoints and is the only consumer of `@neurochess/client/compat`.

Reads at entry never create a guest or change a game. Only explicit Start bootstraps one. Commands follow the [uncertain-command rules](#uncertain-commands).

Recovery sends the same versioned pause command as the Pause control. It reconciles active conflict snapshots with at most three automatic attempts, then requires Retry recovery. An uncertain pause keeps its original command for explicit retry. No recovered active snapshot enables play; an already-paused game needs no write, and Resume is always explicit.

Terminal replay and PGN use the same authorized full-history verification as snapshots. A separate client cursor selects the displayed position without modifying the accepted snapshot. Copy and UTF-8 file download use identical canonical text, with a selectable-text clipboard fallback. These endpoints reject unfinished games. Access loss clears loaded private data. This flow has no providers, rooms or WebSockets.

## Localization

English is bundled and typed, with English fallback. Metadata, configuration errors, the failure screen that an error boundary shows when rendering throws, controls, board descriptions and one polite atomic live region use the catalog. A caught exception is reported to React but never rendered. There is no language selector or browser-language detection.

## Test levels

| Level                              | Examples of what it proves                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vitest in Node.js                  | A lost reply or a reopened game never causes a second paid request. Late responses of another session are rejected                                            |
| Storybook with Vitest Browser Mode | Piece selection, promotion, key recovery, a provider pause and a missing score, including focus. Stories use synthetic data                                   |
| Playwright Test                    | Complete flows of the three modes, an account change, competing tabs, and loss and recovery of the WebSocket                                                  |
| Accessibility and performance      | axe-core, manual keyboard and screen-reader checks, phone sizes and the [browser budgets](../reference/browser.md#responsive-layouts-and-performance-budgets) |

The [testing reference](../reference/testing.md) owns the commands and the release matrix.

## Dependency limits

Check these before adding a runtime dependency, and measure the build afterwards:

- The [production content security policy](../../deploy/Caddyfile) allows styles and scripts only from the web origin. A library that inserts a `<style>` or `<script>` element at runtime does not work, and static hosting cannot supply a per-request nonce.
- Initial JavaScript and CSS stay within the [300 KiB gzip budget](../reference/browser.md#responsive-layouts-and-performance-budgets).
- The license must allow distribution with a GPL-3.0-only application under the [licensing policy](../licensing.md). Add each bundled package, font or artwork to the [third-party notices](../../THIRD_PARTY_NOTICES.md) with its source archive.
- Nothing loads from a third-party origin at runtime.

### Library defaults to change

The chosen libraries work within these limits after the following changes. The list comes from their documentation and source, and the foundation step confirms it in a production build.

| Library          | Default                                                                    | Required here                                                                                |
| ---------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| TanStack Query   | Retries a failed read three times                                          | Turn automatic retries off. Offer an explicit retry and respect `retryAfterSeconds`          |
| TanStack Query   | Pauses work while the browser is offline and sends it after reconnecting   | Set `networkMode: "always"`, so no command leaves later than the user expects                |
| TanStack Query   | Keeps the variables of a mutation in its cache                             | Never pass a provider key, password, reset token or invitation as a variable                 |
| TanStack Router  | Keeps preloaded route data for 30 seconds                                  | Set `defaultPreloadStaleTime: 0`, so Query alone decides freshness                           |
| Base UI          | Inserts a `<style>` in scroll areas and aligned select popups              | Wrap the app in `CSPProvider` with `disableStyleElements` and style these parts in the theme |
| shadcn/ui Charts | Inserts a `<style>` when the configuration gives a series a color or theme | Leave both out and take series colors from the theme                                         |
| Motion           | `AnimatePresence` inserts a `<style>` in `popLayout` mode                  | Do not use that mode                                                                         |
| Motion           | Ignores the reduced-motion preference                                      | Set `reducedMotion="user"` for the whole app                                                 |

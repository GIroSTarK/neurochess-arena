# Browser architecture

**Status:** Approved

[Phase 6](../roadmap.md#phase-6--frontend-redesign) · [Modules](#module-map) · [State](#state-ownership) · [Routes](#browser-routing) · [Dependency limits](#dependency-limits)

## Authority and visits

Build the static React/Vite client in `apps/web` under [ADR-0022](../decisions/0022-frontend-rewrite.md). The [server](../architecture.md#authority-boundaries) decides identity, access, seats, room state, legal moves, positions and results.

A **visit** runs from accepting a destination until departure. Confirmed Start in Arena or Sandbox changes the address within the same visit, keeping the board mounted. Returning later to the same game creates a new visit.

The eight walkthroughs cover [Start](#1-start-with-two-keys), [reload](#2-reload-during-play), [departure](#3-leaving-while-the-model-thinks), [account changes](#4-account-replacement-during-a-turn), [lost AI responses](#5-lost-ai-turn-response), [background updates](#6-telemetry-and-evaluation-during-piece-movement), [room reconnection](#7-socket-lost-just-after-a-human-move) and [replay and rematch](#8-completion-replay-and-rematch).

## Module map

Each module under `apps/web/src/` has one public entry, `index.ts`, except for the [optional route descriptor](#sandbox-web-client). The table lists permitted imports of other modules. Internal imports within a module are allowed.

These boundaries govern browser modules. The [Node build interfaces](../reference/browser.md#hosting-and-build-checks) are separate.

| Module        | Public interface and responsibilities                                                                                                                                                    | May import                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `app`         | `mount`, `createAppRouter`. Startup, routes, visits, handoffs, shell, focus, scroll, theme and error boundaries                                                                          | `identity`, `ui`, `i18n`, lazy `account`, `credentials`, `history`, `game`, `ai`, `rooms` |
| `identity`    | `observe`, `verify`, `profileOptions`, `bootstrapGuest`, `retire`. Each `Scope` exposes a client, QueryClient, signal and `isCurrent()`                                                  | None                                                                                      |
| `account`     | `AuthPage`, `Onboarding`, `AccountPage`. Email, OAuth, profile, sign-out and deletion. Report outcomes to `app`                                                                          | `identity`, `ui`, `i18n`                                                                  |
| `credentials` | `keyListOptions`, `KeySettings`, `CredentialFields`, `createSeatSources`. Masked metadata, opt-in saving, revocation, clearing and per-seat access                                       | `identity`, `ui`, `i18n`                                                                  |
| `history`     | `historyOptions`, `HistoryPage`. Pagination, confirmations and deletion. Report confirmed removal scope to `app`                                                                         | `identity`, `ui`, `i18n`                                                                  |
| `ai`          | `prepareSetup`, `openAi`, `AiView`, `AiStatus`. Setup, discovery, both AI modes, scheduling, recovery, telemetry, comparison and rematch                                                 | `identity`, `credentials`, `game`, `ui`, `i18n`                                           |
| `rooms`       | `RoomEntry`, `openRoom`, `RoomView`, `RoomStatus`. Admission, invitations, HTTP actions, synchronization and presence                                                                    | `identity`, `game`, `ui`, `i18n`                                                          |
| `game`        | `unfinishedOptions`, `readEntry`, `createSession`, `Stage`, `Replay`, `evict`. Shared commands and acceptance, players, board layout, moves, analysis binding, terminal reads and export | `board`, lazy `analysis`, `ui`, `i18n`                                                    |
| `board`       | `Board(position, legalMoves, orientation, …)`. Pieces, keyboard grid, square focus, selection, promotion, move intent and motion                                                         | `ui`, `i18n`                                                                              |
| `analysis`    | `createAnalysis`, `Evaluation`. Verified history, displayed ply, optional sample operations, sample updates, engine and save retries, suspension and disposal                            | `ui`, `i18n`                                                                              |
| `ui`          | Shared controls, secret input, dialogs, tabs, status and focus primitives using props and callbacks                                                                                      | `i18n`                                                                                    |
| `i18n`        | `initEnglish`, `register`, common and startup copy, typed translation and `Intl` formatting                                                                                              | None                                                                                      |
| `sandbox`     | Optional `routes.ts` and lazy `openSandbox`, `SandboxView`, `SandboxStatus`. Guest scope, adapter, recovery and controls                                                                 | `game`, `ui`, `i18n`                                                                      |

Arrows point to imported modules. Dashed arrows load code on demand. The graph omits repeated edges to `ui` and `i18n`.

```mermaid
flowchart TD
  main["main.tsx"] --> init["configure-zod.ts (first)"]
  main --> app
  main --> descriptor["sandbox/routes.ts (optional)"]
  descriptor -.-> sandbox
  app --> identity
  app -.-> account & history & credentials & ai & rooms & game
  account & history & credentials & ai & rooms --> identity
  ai --> credentials
  ai & rooms & sandbox --> game
  game --> board
  game -.-> analysis
  app & board & analysis --> ui
  ui --> i18n
```

### Composition

1. Start `main.tsx` with `import "./configure-zod"`. That sibling imports only Zod and runs `z.config({ jitless: true })` before any schema construction, including shared imports. Running it in the entry body is too late. Then load `styles.css`, optional route data and `app`.
2. Only `app` knows the typed route tree. It passes link elements and navigation callbacks to screens and the observed scope to the authorized mode.
3. The mode supplies its typed state, QueryClient and scoped operations to `game.createSession`. It returns `{ View, Status, activate, dispose }` to `app`. Both components read one session store across route matches. Only synchronous typed transitions write it. Keep timers, network and worker effects separate.

### Module dependency checks

Generate [dependency-cruiser](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md) errors from the module table in [the shared configuration](../../dependency-cruiser.config.mjs). Include resolved re-exports, dynamic imports and type-only edges (`tsPreCompilationDeps`).

- For each `from.path` under `apps/web/src/<owner>/` forbid web source destinations except that owner and the allowed `<other>/index.ts` paths in `to.pathNot`. Reject unknown directories, external access to internals, cycles and unresolved imports. Only the entry composes the app. For dashed edges forbid runtime `to.dynamic: false`.
- Tests and stories may use their own internals and test fixtures. Cross-module rules still apply. Keep [web dependency bans](../development.md#dependency-direction), including Stockfish imports and production imports of tests, stories, fixtures or Storybook.
- Allow public `@neurochess/contracts` types and schemas. Use `@neurochess/client/presentation` for pure position, board, panel and telemetry helpers. Presentation modules and `analysis` cannot import transport entry points.
- Only `analysis` may import from `@neurochess/chess`, and only `replayPositions` for [read-only replay](games.md#deterministic-domain-and-core-contracts). Pass sample operations into `analysis` and translate transport errors at the caller.
- Only `identity` imports `createClient` and keeps the factory private. Request owners may import client types and errors. [ESLint](../../eslint.config.mjs) covers named imports, aliases, namespaces and re-exports. Check resolved paths for direct source access or dynamic client imports outside `identity`.
- Only the Sandbox adapter imports `@neurochess/client/sandbox`. Block outside imports of `sandbox` except the optional descriptor. Test allowed and forbidden imports with fixtures. Verify emitted chunks, optional builds and callback behavior separately.

## State ownership

| Lifetime         | Owner and state                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document         | `app` in React owns theme, menu and one polite atomic live region. Apply theme at the root including portals. Navigation and sign-in keep the choice. Reload defaults to dark. The browser owns full-screen state.                                                                                                                                                      |
| Authority        | `identity` keeps the observed account ID and session generation or guest, expiry, shared verification, client, cancellation and a private QueryClient in memory. Replace all on authority change.                                                                                                                                                                       |
| Server resources | Query holds `identity` profile, `credentials` masked list, `history` pages by cursor and `game` unfinished lookup. Key terminal details, replay and PGN by game ID, version and resource. Remove the unfinished return offer on creation, admission or game entry. Never use it as the live position.                                                                   |
| Visit            | `app` holds destination, token, cancellation, prepared session handle and one-use handoffs in memory.                                                                                                                                                                                                                                                                   |
| Session          | One Zustand vanilla store. `game` owns live snapshot, configuration, capabilities, pending status, recovery, terminal reference and a separate analysis slice. `ai` adds readiness, delay, activity and the original report. `rooms` adds viewer, permissions, connection and presence. Use [narrow selectors](https://zustand.docs.pmnd.rs/reference/hooks/use-store). |
| Screen           | `game.Stage` owns orientation, panel and replay cursor. `board` owns roving square, selection, promotion and motion. `ai` owns expanded commentary. Keep dialogs, scrolling, playback timer and pagination local. Bind selection and confirmation to game and version.                                                                                                  |
| Forms            | [TanStack Form](https://tanstack.com/form/latest/docs/framework/react/guides/reactivity) and Zod handle non-secret inputs. `ai` owns per-seat catalogs. Keep inputs mounted through reflow. Derive previews from form values and live rows from accepted configuration.                                                                                                 |

### Private data

The application's only storage write is `neurochess.account-intent=account` in `sessionStorage`. It records [account intent](#identity-lifetimes) alone. Never persist the session generation, identity IDs, query data or secrets.

- Keep secrets out of URLs except incoming [invitation](../product.md#invitations-and-entry) and [reset](../reference/http-api.md#emailpassword-api) fragments. [Scrub them before routing](#browser-routing) and never forward them.
- Only validated non-secret inputs and safe outcomes enter the router. Keep private records, return targets, controllers, keys and stores out of loader results, errors, router context and history.
- Exclude secrets from React props and state, Form, query keys, caches, mutation variables, DevTools, diagnostics, logs and analytics.

Use uncontrolled secret fields with imperative clearing and direct client calls for writes. Keep private values in page memory and expose only readiness and operations.

- `ai` retains the controller ID and seat source closure. A raw key may live only in that closure and its current masked field. Use it only for discovery, inference or explicit saving. Follow [key lifetimes](identity-and-credentials.md#session-only-credential).
- `account` reads passwords only at submission and clears them immediately. Submit the reset token only on user action. Destroy it on success, departure or `pagehide`.
- `rooms` owns [invitation handles](#private-rooms). Keep only the inputs allowed by the [operation's retry rules](../reference/frontend-integration.md#reconciliation-and-retries). Clear fields and release references on replacement, disposal and `pagehide`.

### Identity lifetimes

`identity` [observes and binds the client](../reference/frontend-integration.md#bind-one-client-to-one-observed-identity) before private reads. Fetch the account profile before gameplay.

| Event                                                                             | Account intent                                                                                                        |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Observe an authenticated account                                                  | Set the [marker](#private-data). A valid account takes precedence.                                                    |
| Sign-in fails or OAuth is cancelled                                               | Keep the previous intent.                                                                                             |
| Session expiry, unexpected loss, unconfirmed sign-out or unconfirmed deletion     | Keep account intent across reloads. If the session is missing, require **Sign in** or explicit **Continue as guest**. |
| Sign-out or deletion is acknowledged, or the user explicitly continues as a guest | Clear the marker.                                                                                                     |

If `sessionStorage` is unavailable, keep intent in page memory. When intent is unknown (including after reload) and no account is present, require **Sign in** or explicit **Continue as guest** before guest entry. Never infer guest intent from a storage failure.

- Share concurrent session checks independently of each caller. Recheck on focus, `pageshow`, payload-free BroadcastChannel signals and every 15 seconds. At an operation boundary, recheck if the last successful observation is older than 15 seconds.
- Verify the [session binding](identity-and-credentials.md#account-sessions) before each profile request and again before accepting a successful response. Refresh onboarding, username and avatar in place on edits or renewal.
- On focus and deletion signals, recheck access to the displayed private resource even if account and generation match. Use a fresh authorized read, such as `games.getDetails(id)` for a displayed game. This check cannot [settle an uncertain AI turn](#5-lost-ai-turn-response) or trigger recovery.
- On replacement, expiry, revocation or exit from the observed branch, synchronously invalidate the scope, hide its subtree, dispose the visit and cancel and clear its QueryClient before resolving another identity. Check the captured scope, visit, game and operation on **every** completion, including imports, timers and socket frames.
- If a session check fails, keep entry blocked and offer **Retry** after any [cooldown](../reference/frontend-integration.md#deadlines-and-rate-limits). Only a successful [account check](../reference/http-api.md#account-sessions) can establish that no account is present.
- When a protected resource denies access, clear affected data and keys immediately and ignore earlier successes. End game access on a private 404. Keep the session on [sign-in and reset form errors](../reference/frontend-integration.md#was-the-write-sent).
- In `onAccessLost`, retire the scope before the caller receives the error. Recheck identity outside the retired scope. Follow the [first guest lookup exception](#first-guest-entry) and handle `PROFILE_REQUIRED` through shared onboarding.
- For `PROFILE_UNAUTHORIZED`, limit that recheck to one per pending entry, even across scope changes. Recheck immediately and, if signed in, read the profile with a fresh client. If the mismatch persists, block entry until explicit **Retry**. Never replay a profile write.
- Require [recent sign-in and separate confirmation](../product.md#private-history-and-deletion) for account deletion. Clear private state on submission except what the bound request and outcome require. Only acknowledgement confirms deletion. Observe afresh after intentional auth changes.

For narrower removals, block affected observers and invalidate outstanding reads before [cancelling](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation) and removing entries. Combine query and lifetime signals.

1. Evict all resources and samples for a deleted game. Clear history covers all terminal games.
2. Drop every history page, reset to newest and refresh. Never restore stale rows on failure.
3. Send a payload-free deletion signal so other tabs perform the access check above.

#### First guest entry

On [routes that check the public slot](#route-tree-and-reads), `app` keeps the pending form or [invitation](../product.md#invitations-and-entry) unbound in memory for this entry. Discard it on departure, identity change or `pagehide`.

1. Once guest entry is allowed, read `games.unfinished()` without bootstrapping. On success, bind the inputs to the current scope. A successful protected guest read (even an empty slot) or guest bootstrap establishes guest authority.
2. Handle a validated `401 UNAUTHORIZED` from this initial lookup in the `app` entry coordinator. [The client](../../packages/client/src/game-request.ts) has already called `onAccessLost`. Outside the retired scope's `isCurrent()` guard, check that the same entry and lookup are still pending and no guest authority was previously established. Allow this exception once, never for a private game read or a lost guest session or seat.
3. Have `identity` recheck the account outside the aborted lifetime. On failure, **Retry** repeats the session check. If an account appeared, discard the pending guest inputs and follow account entry.
4. If the account is still absent and the same entry still permits guest play, `identity` creates one fresh guest scope. Bind the pending inputs to it without repeating `games.unfinished()`.

Only [explicit user action](../reference/frontend-integration.md#account-and-guest-entry) may bootstrap a guest. Serialize [bootstrap](../reference/http-api.md#guest-bootstrap) across all tabs sharing the guest cookie, including [Sandbox](#sandbox-web-client) when enabled. Wait for the response to set the cookie before allowing another bootstrap. Concurrent requests without a cookie can create different guests, leaving one tab without access to its game.

After waiting, recheck the pending action, destination and identity. Discard stale actions. In public modes, check for an account again and cancel the guest action if one appeared. Sandbox remains guest-only.

## Browser routing

Use one [code-based TanStack route tree](https://tanstack.com/router/latest/docs/framework/react/routing/code-based-routing) with pathless parents, browser history in production and memory history in tests. Keep startup, shell, navigation, route declarations, validation and failure UI eager.

1. Validate the environment before creating history. Apply the [incoming URL rules](../reference/browser.md#incoming-url-fields) before routing. Scrub reset and invitation fragments, callback fields and any supplied auth returns with `replaceState`. Hold validated inputs in one-use memory until their destination takes them.
2. Derive links and validation from the same definitions. Apply the [URL rules](../reference/browser.md#browser-routes) to raw initial and traversal targets via `createBrowserHistory({ parseLocation })`. Matching can collapse empty segments before `beforeLoad`. Set case-sensitive matching and `trailingSlash: "preserve"`.
3. Project invalid targets to the unmatched route in memory while preserving the scrubbed address. Recheck generated targets and preloads before observation or requests.

### Route tree and reads

`root` owns the shell and error boundaries. Its children are `observed`, optional Sandbox and the unavailable fallback. Only the two Arena leaves share the pathless `play` layout.

**Preload code only.** No visit, identity change, API call or handoff consumption. On navigation, `beforeLoad` checks identity and access after target validation. Loaders prepare authorized data and code without returning records, bootstrapping guests or issuing gameplay commands.

| Branch and path                                                                                                | Entry checks and reads                                                                                                                                                                    | Lazy content                                                          |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `observed / play` · `/`                                                                                        | Guest or onboarded account. Check `games.unfinished()` across public modes and offer Return to game. Read masked keys for account setup.                                                  | `game`, `ai` setup, account key controls as needed                    |
| `observed / play` · `/games/$gameId`                                                                           | Same access. Fresh `games.getDetails(id)` selects the mode except on [Start](#start-handoff). Unfinished AI may read masked keys. Rooms require `rooms.read`. Terminal games load replay. | `game` with authorized `ai` or `rooms`. Defer replay until completion |
| `observed` · `/rooms`                                                                                          | Same unfinished lookup and return offer. Verified, onboarded account may create. Guests can sign in or join.                                                                              | `rooms` entry                                                         |
| `observed` · `/rooms/join`                                                                                     | Resolve supplied code. Check identity and slot before explicit Join by a guest or verified, onboarded account.                                                                            | `rooms` entry                                                         |
| `observed` · `/history`                                                                                        | Onboarded account, newest page. Give guests guidance without fetching history.                                                                                                            | `history`                                                             |
| `observed` · `/account`, `/account/credentials`                                                                | Account even before onboarding. Read profile and, for credentials, masked metadata. Guide guests to sign in.                                                                              | `account` profile or `credentials` settings                           |
| `observed` · `/auth/sign-up`, `/auth/sign-in`, `/auth/verify`, `/auth/forgot-password`, `/auth/reset-password` | Public forms with session context. Loaders never authenticate, submit tokens or resend links.                                                                                             | `account` auth screens                                                |
| Optional · `/sandbox`, `/sandbox/games/$gameId`                                                                | [Independent guest scope](#sandbox-web-client). No public observer.                                                                                                                       | Enabled descriptor's dynamic import                                   |
| Unmatched                                                                                                      | No observation or API reads. Exclude test-only routes from production.                                                                                                                    | Eager fallback                                                        |

When a task requires a username, render `account.Onboarding` before loading the feature. Follow the [auth return rules](../reference/browser.md#account-ui). Split heavy subviews inside their modules, including credentials settings, room admission and replay controls.

Share [Query options](https://tanstack.com/router/latest/docs/framework/react/guide/external-data-loading) between loaders and components. Use `fetchQuery` with `staleTime: 0` on access-sensitive entry and [disable automatic refetch](#library-defaults-to-change). Order results by scope and resource generation.

Check for an [Arena or Sandbox URL mismatch](../reference/browser.md#arena-entry-data) before routing the result. `game.readEntry` sends matching live details directly to the session and terminal details to Query. Cancelling a loader detaches its waiter. Only the owner cancels shared work.

### Game entry

`app` tracks one current visit outside React. Subscribe once to [router events](https://github.com/TanStack/router/blob/main/docs/router/guide/router-events.md) before mounting the provider. At `onBeforeNavigate` compare the validated destination with the current visit, including any pending destination.

- Keep the visit for a same-entry refresh. Detect [skip-link traversal](../reference/browser.md#arena-entry-data) before comparing entry keys, which may change in either direction. Return valid state from `parseLocation` even when a native anchor leaves `history.state` null.
- Retarget the visit only for a matching [Start handoff](#start-handoff). Any other page change retires the source. Neither a fragment nor a history key revives it.
- Prepare once per token. Share pending work, discard superseded results and publish only to the matching visit. The shell and play layout subscribe to its stable handle via [`useSyncExternalStore`](https://react.dev/reference/react/useSyncExternalStore) and render `Status` and `View` only while it matches.
- Only the committed destination leaf activates that session. Capture the visit in its effect. Repeated reads may update permissions and newer authorized data, never reset keys, reinitialize the session, regress state or start a turn.

### Start handoff

Only a validated Arena or Sandbox creation (201) qualifies. Immediately before [navigation](../reference/browser.md#arena-entry-data), register a one-use handoff with `app` in memory, bound to authority, source visit, session and exact destination including game ID.

On a match, retarget the existing visit. The loader skips the entry read and the committed leaf skips recovery. Preserve scroll. Mismatch, failed navigation or supersession discards the handoff and retires the source. Discovery, conflicts and uncertain replies never qualify. [Rooms](#private-rooms) use a new visit.

### Navigation and errors

Give pages localized metadata and focus the single main region after explicit navigation renders. Follow [command focus exceptions](../interaction.md#focus-during-commands). Set native scroll restoration to manual. Keep a bounded map of offsets by entry key in document memory, without private paths. Restore after Back/Forward renders. Focus without scrolling and suppress scroll resets on handoffs or same-page updates.

Keep expected failures local and route errors limited to bounded, localized codes. Use plain dynamic `import()` for routes and `React.lazy` for deferred components. An eager boundary keeps navigation and explicit Reload usable after failed imports. Never auto-reload, store retry markers or expose caught values in React diagnostics or UI.

## HTTP transport

Use the [typed client](../reference/frontend-integration.md) for credentialed no-store requests with `referrerPolicy: "no-referrer"` and validated room frames. Combine caller and lifetime cancellation through verification. Follow [client deadlines and rate limits](../reference/frontend-integration.md#deadlines-and-rate-limits). Sandbox uses the ordinary 10-second deadline.

Retain only validated status, codes, process-local request IDs, cooldowns and authorized conflict data. Follow [write classification](../reference/frontend-integration.md#was-the-write-sent) to distinguish a withheld response from a request that never left.

## AI game session

`ai` owns the execution loop. Check the same conditions in selectors and synchronously on intent. Lock before React renders pending state. Use the accepted snapshot, configuration, session and [current capabilities](../reference/frontend-integration.md#enabling-game-actions). Respect explicit denials. The server checks every command.

| Action                        | Eligibility                                                                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pause, Stop, self-resignation | Independent of keys and capability reads, including during inference. Pause active play or interrupt this tab's pending Step. The owner can stop an unfinished game. Only the configured human can resign their color, even off-turn or paused.                          |
| Human move                    | No capability read required. Configured human's active turn, legal move, settled command and recovery state.                                                                                                                                                             |
| Automatic AI turn             | Only acknowledged Start or Resume begins continuous play. Require active play, configured AI to move, its source ready, live control, settled recovery and no unresolved operation. Missing `canRequestAiTurn` alone does not block this sequence. Reads never start it. |
| Resume or Next move           | Paused with current `canResume` or `canStep` respectively. Require ready sources and settled recovery and execution. Acquire or confirm control, then recheck. Step requires the AI to move. Recovery Pause is independent of these flags.                               |

- Run one [AI turn](../reference/frontend-integration.md#ai-versus-ai) at a time. When a turn or Step starts, discard prior reads and eligibility flags. Block Resume, Step and automatic dispatch while execution is outstanding or blocked. Apply [pacing](../interaction.md#delay-between-moves) only between automatic AI-versus-AI turns. After an accepted [human move](../reference/frontend-integration.md#ai-versus-human), dispatch as soon as eligible.
- Renew the controller during inference, human turns and ordinary Pause. Stop renewal and dispatch on [control failure](../reference/frontend-integration.md#game-commands). Apply the [confirmed AI pause restrictions](../interaction.md#confirmed-ai-pauses) even when the server flags permit continuation.
- Serialize Pause, confirmed Stop and confirmed self-resignation separately from inference. Stop scheduling on intent. Acceptance invalidates pending inference. Ordinary Pause keeps keys and details.

Track the next automatic AI turn's due time independently of the timer callback. While the [controlling tab](../product.md#controlling-tab) is hidden, keep the visit and follow the [normal lease rules](games.md#ai-controller-presence-and-recovery). Let an outstanding turn finish. Check visibility immediately before dispatch. Hiding alone sends no command.

- When the tab becomes visible, respect [unresolved commands](#uncertain-commands) and recheck authority, the accepted revision and control. If the tab returned before the due time, preserve the existing schedule.
- If the turn fell due while hidden, block automatic dispatch even if the timer runs only after the tab becomes visible. For the same active revision under live control, send one [ordinary Pause](../reference/frontend-integration.md#ai-versus-ai) with `controllerId` as soon as possible. Share the lifecycle lock with user actions so the timer and visibility change cannot both send Pause. Keep keys and details. Never replay missed ticks.
- When this tab's automatic Pause succeeds, keep the returned game ID and paused revision in visit memory for [pause feedback](../interaction.md#confirmed-ai-pauses) only. Clear them on revision change or departure. Never infer the cause from visibility alone.
- An unconfirmed Pause follows [command recovery](../reference/frontend-integration.md#game-commands). If control expired, use controller recovery. After a confirmed pause, require explicit Resume or eligible Next move.

`credentials` refreshes masked metadata after writes, on focus, `pageshow`, cross-tab signals and every 15 seconds while needed. Keep the previous display during checks. Revoke and clear invalidate older reads and removed selections.

If a selected saved record disappears or changes, drop that selection and stop scheduling AI turns, even if the other seat is moving. Identify each affected seat. Metadata alone cannot confirm a server pause. While active, offer Pause to [restore keys](../interaction.md#credential-and-telemetry-rules) or confirmed Stop. Honor any [already dispatched result](../product.md#saved-credential-use-and-revocation) that remains authorized.

Keep [recovery fields mounted](https://base-ui.com/react/components/dialog) for the paused revision under the same credential owner. Revalidate source and provider on continuation. Follow [dialog and consent rules](../interaction.md#credential-and-telemetry-rules) and [save reconciliation](../reference/frontend-integration.md#saved-credentials).

## Uncertain commands

`game` serializes human moves and lifecycle decisions. Reserve the operation before any await. Check the game, operation and version before accepting an HTTP reply or synchronized room frame. Never accept an older version.

Pass bound [`GameCommandApi`](../../packages/client/src/game-command-api.ts) operations to `game`. The public client exposes `bootstrap` as `auth.bootstrapGuest` and `snapshot` as `games.getSnapshot`.

- Derive UCI choices and promotion suffixes only from `legalMoves`. Keep the accepted board pending acknowledgement. A rejection requires an authorized read before further movement. On read failure leave inspection available and play blocked.
- On [conflict](../reference/frontend-integration.md#reconciliation-and-retries) clear stale selection, promotion and confirmations. Require fresh confirmation for another Stop, resignation or closure.
- After an unconfirmed move or lifecycle action, block new commands, AI dispatch and renewal. Follow the [operation-specific retry rules](../reference/frontend-integration.md#game-commands). An unchanged revision cannot exclude a late commit. AI continuation still needs a recovery Pause.

Track an unresolved AI turn or Step separately from the serialized lifecycle action. When both are outstanding, apply these checks to each authorized update.

1. An authorized terminal snapshot settles both operations, including when another client ended play. Switch to [terminal state](#8-completion-replay-and-rematch) without another command.
2. A newer unfinished revision retires the old lifecycle decision, even if the turn reply arrives first. Ignore superseded replies. Require fresh confirmation to stop or resign at the new revision. A late turn reply never restarts scheduling.
3. At the same revision, wait for a pending lifecycle reply. For an unconfirmed Stop or resignation, require explicit retry with the identical ID and body before any new recovery command. Preserve it if the retry is also uncertain.

Once no Stop or resignation is outstanding, resolve any remaining inference uncertainty through [Synchronize and pause](../reference/frontend-integration.md#lost-ai-turn-response). This also handles an unresolved Pause. Never resend inference.

## The Quiet game view

`app` renders the active mode's `Status` in the header, selecting lifecycle, activity and connection separately from the same store as controls. Setup and non-game pages show session status. Highlight Arena or Private rooms by authorized mode.

Use one responsive tree for [Quiet](../design-system.md#layout). Preserve the shell, board, seat forms, focus, panels and pending promotion across reflow. Follow [panel selection](../interaction.md#game-screens) through completion.

Use one lazy analysis worker and scheduler per authorized view. Bind results to the [exact request](analysis.md#sample-identity-and-scores). Follow [scheduling and disposal](analysis.md#scheduling-and-lifetime) and [saved sample verification](analysis.md#private-persistence-and-replacement). Engine and saving retries never block or restart play.

Run one verification pass per accepted UCI history with the read-only [`replayPositions` iterator](../../packages/chess/src/positions.ts). Yield every eight positions or eight milliseconds, whichever comes first. The iterator copies its input when iteration starts. When history grows, start a fresh pass from ply zero over the latest history. If a pass is running, finish it first and combine pending extensions into one pass. Reuse verified results for unchanged prefixes. A cursor change or a new revision without new moves needs no new pass.

## Private rooms

`rooms` owns [admission and socket operations](../reference/frontend-integration.md#private-human-versus-human). Keep unresolved inputs only in the visit for [explicit retries](../reference/frontend-integration.md#game-commands). Follow [invitation lifetime](../product.md#invitations-and-entry) through sign-in and onboarding.

On successful Create or Join, `app` passes the accepted room and any issued code in memory to the exact [new visit](../reference/browser.md#arena-entry-data). Check authority and destination. Discard unclaimed data on failure or departure.

Clear the entry reference in a microtask after the committed view adopts it so StrictMode setup can repeat safely.

Bind the [sharing value](../interaction.md#invitation-sharing) to the game ID and `room.snapshot.version` returned with the code on Create or Replace. A newer accepted revision invalidates the old value, even when `invitationAvailable` stays true after replacement in another tab. Adopt a new code only from the matching issuance acknowledgement at the current revision, including when its socket update arrived first. Discard late codes for older revisions. Clear the value on revocation, admission or closure.

This handoff never grants the [Start exception](#start-handoff). Use normal entry reads. For unfinished rooms start the socket after `rooms.read` on committed entry. Render [waiting and disconnected states](../interaction.md#private-room-interaction) separately. Only synchronized viewer permissions enable [room actions](../product.md#room-lifecycle-and-permissions).

## Sandbox web client

`main.tsx` passes the optional result of `import.meta.glob('./sandbox/routes.ts', { eager: true, import: 'default' })` to `app`. The side-effect-free descriptor constructs no schemas. Only under the literal [build flag](../development.md#environment-contract) `import.meta.env.SANDBOX_ENABLED === "true"` does it provide path validation, link builders, navigation metadata and `() => import('./index')`. No public module names a Sandbox route. A missing directory leaves an empty [glob](https://vite.dev/guide/features.html#glob-import) match even when enabled.

The enabled module owns a guest-only scope and QueryClient with the existing guest cookie and [independent slot](../decisions/0012-independent-sandbox-game-slot.md). One adapter declares endpoints and implements `GameCommandApi` using `@neurochess/client/sandbox` transport and full-history validators. No account observation, providers, sockets or account persistence.

- Read readiness on [entry](../reference/browser.md#sandbox-ui). At setup, look up the unfinished Sandbox game. On a private game URL, read authorized details and check the [route](../reference/browser.md#arena-entry-data) before using the snapshot or starting recovery.
- Only explicit Start bootstraps. Follow the [cross-tab bootstrap rule](#first-guest-entry). On confirmed creation accept the active version-zero position and use the [Start handoff](#start-handoff). Enable the first legal move immediately.
- After discovery, reload, return or creation conflict, pause an active game on committed entry with the versioned Pause command. Reconcile active conflicts for at most three automatic attempts, then require Retry recovery. Keep uncertain commands for identical explicit retry. A paused snapshot needs no write. Block play until explicit Resume.
- Both colors use the shared board, [command handling](#uncertain-commands), replay and PGN verification. Access loss clears the session to preview and requires a fresh explicit Start.

## Session walkthroughs

### 1. Start with two keys

1. `ai.prepareSetup` creates one session and `credentials.createSeatSources()` closure for both seats. [Load models](../reference/frontend-integration.md#ai-versus-ai) only on request. Provider, key or source changes invalidate stale results and dependent choices. Follow [AI setup](../interaction.md#ai-setup) when a seat becomes human.
2. Lock Start synchronously. Validate the 201 against the operation and authority, accept snapshot and configuration, claim control and start renewal. [Reconcile](../reference/frontend-integration.md#game-commands) a lost reply or conflict without transferring setup keys. A failed claim requires recovery of the created game.
3. Use the [Start handoff](#start-handoff) with `resetScroll: false`. Only the still-current Start action may dispatch the opening AI move or wait for the human after navigation. Keep both sources and the same controller. No second acquisition, Resume or recovery Pause. Pause and Stop work before any details read or turn reply.
4. Render `AiView` beside the leaf outlet in the pathless parent. Key `game.Stage` by visit only. Keep the header, far player, board, near player and primary action in stable [React positions](https://react.dev/learn/preserving-and-resetting-state). Reserve turn labels and center the replacement action at the same desktop coordinates. Swap setup for details inside the right column. Keep pending fallbacks inside slots. Focus the current square when Start disappears only if focus has not moved.

### 2. Reload during play

Without a handoff, `ai.openAi` publishes the authorized unfinished position with movement and scheduling blocked. The committed leaf schedules `activate` via `setTimeout(…, 0)`. Cleanup cancels the timer without disposing the session. The first [StrictMode setup and cleanup](https://react.dev/reference/react/StrictMode) send nothing.

The surviving task checks visit, authority and game, then changes `awaitingEntry` to `recovering` synchronously before any await. Only this transition dispatches the [recovery Pause](../reference/frontend-integration.md#return-refresh-or-server-restart). Repeated loaders, effects and remounts cannot repeat it.

This guarantees one initial dispatch per committed visit. Delivery can still fail. Apply the [recovery Pause limit and retry rules](../reference/frontend-integration.md#game-commands). On success show the paused board and **Restore keys** without moving focus or scroll.

Select [room synchronization](#private-rooms) or terminal replay instead when applicable. Render, preload, focus, Query refresh and socket restoration never initiate turns.

### 3. Leaving while the model thinks

Retire the source **before** waiting for guards, loaders, code or unmount. Revoke its token and call idempotent `dispose`. Abort requests, evict visit queries, clear inputs and private data, stop timers and heartbeats, close sockets and terminate analysis. Show neutral pending content with navigation. Ignore late replies. The [lease](games.md#ai-controller-presence-and-recovery) handles absence without an unload write.

Remember the retired entry until `onRendered` confirms departure. If navigation fails or Back cancels it first, keep it inactive. Only **Return to game** starts fresh recovery. Back after successful departure uses ordinary re-entry.

Dispose on fatal failure, root teardown and `pagehide` too. On `pagehide` also clear handoffs, identity observation, forms and private caches. A persisted `pageshow` revalidates the URL and observes identity afresh before re-entry. Hiding a tab blocks [new AI turns](#ai-game-session), suspends analysis and stops replay playback without retiring the visit.

### 4. Account replacement during a turn

A cross-tab signal prompts `identity.verify`. Changed account or generation [retires the scope](#identity-lifetimes). Immediately remove the visit and header status, stop dispatch and renewal, and drop both sources. Show neutral session checking before onboarding, sign-in guidance or a newly authorized view. Neither a notification nor an old turn result can open or recover a game for the replacement account.

### 5. Lost AI turn response

`ai` marks the turn or Step uncertain. Freeze scheduling, heartbeats and telemetry polls. Keep the accepted board. Neither focus nor a pending read can settle the command. Only [**Synchronize and pause**](../reference/frontend-integration.md#lost-ai-turn-response) starts recovery. Never resend inference. Continuation requires successful recovery and a new user action.

### 6. Telemetry and evaluation during piece movement

1. `game` keeps board props stable across metadata updates. `Board` uses the presentation FEN parser. Only accepted moves and replay steps trigger movement. Follow [board orientation, flip and check rules](../interaction.md#board). No command waits for animation.
2. `ai` owns [telemetry reads](../reference/frontend-integration.md#telemetry-and-cost). Store the original report in the session slice. Query's [structural sharing](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults) can lose the client's revision association. Stop polling on uncertainty or lost access.
3. Retain the [covered move count](../reference/frontend-integration.md#telemetry-and-cost) across revisions, cancel obsolete reads and drop outdated replay and export data. Label stale totals and leave new plies pending. A newer report cannot override turn uncertainty.
4. `analysis` emits a verified sample for its history prefix. Update only the sample slice so the panel and graph can change during movement.

### 7. Socket lost just after a human move

- `game` sends the locked move once over HTTP. Its lifetime belongs to the visit. On disconnect `rooms` retires only that connection, clears presence and blocks commands. Show the last authorized board with a warning. An HTTP acknowledgement can advance it without restoring permissions.
- Follow the [bounded reconnect schedule](rooms.md#browser-room-reconnection). Only a full `snapshot` from the current connection at or above the accepted revision restores synchronization. Block actions until permissions cover that revision.
- Ignore retired frames. Accept equal-version anonymization and permission changes in `update`. Compare `revision.version` to the accepted version. Track `presence.sequence` per connection. Presence grants no rights.
- A newer snapshot retires an unresolved move. At the same version offer only [explicit identical retry](#uncertain-commands) after synchronization. A terminal update ends the subscription. `access_lost` clears the private view and stops reconnects.

### 8. Completion, replay and rematch

At the first terminal revision `game` ends commands. `ai` stops inference, renewal and polling and clears sources. `rooms` closes its socket and clears invitations. Preserve the authorized visit, analysis and selected panel. Direct terminal entry skips leases, sockets and credentials.

Publish the complete final resource to the scoped QueryClient. Replace the live Zustand branch with its terminal key. Header and board share that record. Pin it until disposal and evict it on departure or access loss.

- `game.Replay` uses the [validated archive](../reference/frontend-integration.md#replay-history-and-analysis). Refresh AI telemetry. Follow [archive failure and Retry behavior](../interaction.md#replay). `Stage` initializes one cursor. Controls, SAN list, graph and its [accessible alternative](../interaction.md#stockfish-analysis) share its selection callback. Use the selected ply for [each AI seat’s commentary](../interaction.md#commentary), move details and analysis. Use `initialFen` at zero and recorded FENs thereafter.
- Dispose the local playback timer with the view. Keep it independent of live scheduling. Fetch PGN on demand and use identical canonical text for copy and UTF-8 download. Follow [replay controls and focus](../interaction.md#replay).
- For [rematch](../product.md#ai-rematch), `ai` projects the permitted fields. `app` holds the draft only for the same authority and next setup visit. Both [setup actions](../reference/browser.md#arena-entry-data) dispose the terminal visit. Discard the draft on mismatch, cancellation, access failure, entry error or an occupied slot. Otherwise consume it once and focus setup with pending models.

## Localization and tests

Bundle typed English with English fallback, no detection or language selector. Use `i18n/en.ts` for shared copy, `i18n/legal-en.ts` for the [static HTML build](../reference/browser.md#static-legal-pages) and each feature's `en.ts` for its namespace.

[Register](https://www.i18next.com/overview/api#addresourcebundle) namespaces with their chunks. Augment types at the owner so `i18n` never imports features. Translate complete messages, metadata, configuration and fatal errors, board labels and announcements. Keep domain and transport output language-neutral.

- **Logic.** Colocate `*.test.ts`. Use Vitest in Node with deterministic clocks, delayed clients and the production tree in `app` router tests. Cover [all eight transitions](#session-walkthroughs), late results, same-version changes, controller races and command counts.
- **Components.** Colocate `*.stories.tsx`. Use synthetic fixtures, both themes and role/name interactions in Storybook and Vitest Browser Mode. Exercise promotion, focus, paused recovery, missing data, reduced motion and long translations. Announce moves, check, connection and results once without streaming metrics.
- **Shared fixtures.** Keep setup, helpers and fixtures in `apps/web/test/`. Only tests and stories may import them from `src/`. Story fixtures must be browser-safe.
- **Browser.** Use Playwright Test in `test/e2e` for all modes, navigation, storage, account replacement, competing tabs, reconnection and access denial. Combine axe-core and manual checks under the [testing matrix](../reference/testing.md) and [interaction checklist](../interaction.md#accessibility-and-acceptance).

For each new route check metadata, URL builders, [entry reads](#route-tree-and-reads), history and focus. Test real Back during and after loading. Hovering or focusing a link must issue no API requests.

- Test [first guest entry](#first-guest-entry) with two tabs in one browser context and no guest cookie. Delay the first bootstrap response and verify both tabs use the same guest. Repeat with an account sign-in while the second tab waits and verify its pending public guest action never runs.
- Hold the first AI reply open and test Pause and Stop before any details read.
- Simulate losing both a turn reply and the acknowledgement of Stop or resignation. Check [recovery order](#uncertain-commands) at the same revision, after a late turn reply and after another client ends play.
- Revoke Black's saved key in another tab during White's turn. Accept White's authorized result and verify that Black's request never starts.
- Check [model ordering](../interaction.md#ai-setup) with mixed capabilities and a search filter.
- Test successful, failed and unconfirmed Save in setup and Restore keys. Check that the seat keeps its source and settings until an explicit switch. After success, verify that pressing Save again sends nothing without fresh consent and a label. Retry an unconfirmed save with an unchanged tab key and verify a replacement key is never submitted for the original save.
- Hide the tab during inference, a delay and a human turn. Return before the next automatic turn is due and check uninterrupted play with a live lease. Let the turn fall due while hidden, including with a delayed timer. Expect one ordinary Pause and no inference until explicit continuation.
- Check [pause feedback](../interaction.md#confirmed-ai-pauses) after a confirmed automatic Pause, a lost reply, reload and a later user Pause. Let the lease expire during a hidden human turn and verify controller recovery.
- Shorten a running delay below the elapsed time and check for a single eligible dispatch.
- Traverse a skip link in both directions without losing control or sending Pause.
- Check that replay navigation and hiding the page stop playback without gameplay requests.

If the [Sandbox screen](../product.md#development-sandbox) ships, run the [browser regressions](../architecture.md#verification-strategy) with it enabled. Expect zero recovery pauses after Start and one on active reload. Always test disabled and missing-module builds. In production check startup for CSP violations and simulate a missing route chunk. Navigation and manual Reload must remain usable without automatic reload or extra storage keys.

## Dependency limits

Check each runtime addition before adopting it and measure the production output afterwards.

- Test runtime scripts and styles against the [CSP baseline](#production-csp). Flag any features that need a different policy or a workaround.
- Split charts from the rest of analysis and fetch the engine only for authorized computation. Review the [initial JavaScript and CSS sizes](../reference/browser.md#responsive-layouts-and-performance-budgets) when adding dependencies.
- The license must allow distribution with a GPL-3.0-only application under the [licensing policy](../licensing.md). Add each bundled package, font or artwork to the [third-party notices](../../THIRD_PARTY_NOTICES.md) with its source archive.
- Self-host runtime dependencies, fonts, artwork and engine assets. Provider avatars follow the [existing image policy](../reference/runtime.md#browser-and-response-security).

### Production CSP

Use the [browser security baseline](../reference/runtime.md#browser-and-response-security) during development. Avoid inline scripts and style blocks. The final release policy remains open.

Before release, compare these options using the components the app actually ships.

| Approach                                                                                                                                               | Benefit                                                  | Cost                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------- |
| Keep the baseline policy                                                                                                                               | Limits style injection and works with static HTML        | Some components need the adjustments below                                  |
| Allow [hashes for fixed style blocks](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src)           | Permits specific CSS without changing HTML delivery      | Every change to the CSS requires a matching hash                            |
| Use [per-response nonces](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP#nonces)                                                         | Supports dynamic styles in libraries that accept a nonce | Requires generating matching headers and HTML for each response             |
| Allow inline [style elements](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src-elem) more broadly | Reduces the need for library overrides                   | Allows more injected CSS, including styles the application did not generate |

Evaluate script permissions separately. Test the candidate policy with the UI, Stockfish worker, authentication and room connections before release. Record the choice and its trade-offs.

### Library defaults to change

Confirm these settings in the production build. Keep using [semantic theme roles](../design-system.md#theme-and-component-rules), with the default palette disabled.

| Library         | Default                                                                                                                                     | Required here                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TanStack Query  | Retries a failed read three times                                                                                                           | Set `retry: false` for queries and mutations, disable `retryOnMount`, respect cooldowns and offer explicit Retry                                                         |
| TanStack Query  | Pauses work while the browser is offline and sends it after reconnecting                                                                    | Set `networkMode: "always"`, so no command leaves later than the user expects                                                                                            |
| TanStack Query  | Keeps the variables of a mutation in its cache                                                                                              | Never pass a provider key, password, reset token or invitation as a variable                                                                                             |
| TanStack Router | Keeps preloaded route data for 30 seconds                                                                                                   | Set `defaultPreloadStaleTime: 0`, `defaultPreload: false` and `defaultGcTime: 0`. Query decides freshness                                                                |
| TanStack Query  | Can refetch on mount, focus or reconnect                                                                                                    | Disable these triggers for private reads. Owners schedule the checks above and observe backoff                                                                           |
| TanStack Router | Built-in [scroll restoration](https://tanstack.com/router/latest/docs/framework/react/guide/scroll-restoration) can write sessionStorage    | Keep `scrollRestoration: false` and restore offsets from memory                                                                                                          |
| TanStack Router | `lazyRouteComponent` can write `tanstack_router_reload:…` to sessionStorage and reload on a missing chunk                                   | Do not use this helper directly or through generated code. Use [dynamic imports and explicit reload](#navigation-and-errors)                                             |
| Zod             | Constructing an object schema can probe `new Function` and trigger a [CSP violation](../reference/runtime.md#browser-and-response-security) | Import `./configure-zod` first to set `jitless: true` before any schema or contract imports                                                                              |
| Motion          | Ignores the reduced-motion preference                                                                                                       | Set [MotionConfig](https://motion.dev/docs/react-accessibility) to `reducedMotion="user"`. Use `motion-safe:` and finish active motion immediately on preference changes |

The following adjustments support the CSP baseline. Revisit them when choosing the release policy.

| Library          | Default                                                                    | Option under the CSP baseline                                                                                                              |
| ---------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Base UI          | Inserts a `<style>` in scroll areas and aligned select popups              | Wrap the app in [CSPProvider](https://base-ui.com/react/utils/csp-provider) with `disableStyleElements` and style these parts in the theme |
| shadcn/ui Charts | Inserts a `<style>` when the configuration gives a series a color or theme | Leave both out and take series colors from the theme                                                                                       |
| Motion           | `AnimatePresence` inserts a `<style>` in `popLayout` mode                  | Use a presence mode that avoids runtime style elements                                                                                     |

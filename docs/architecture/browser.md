# Browser architecture

**Status:** Approved

[Phase 6](../roadmap.md#phase-6--frontend-redesign) · [Modules](#module-map) · [State](#state-ownership) · [Routes](#browser-routing) · [Dependency limits](#dependency-limits)

## What the architecture step decides

A **visit** starts when the app accepts a destination and ends when the user leaves it. A confirmed Start in Arena or Sandbox changes the address of the current visit. Opening even the same game later creates a new visit. The board stays mounted through Start. Leaving stops new requests before the next page loads.

Build the static React/Vite client from scratch in `apps/web` under [ADR-0023](../decisions/0023-frontend-rewrite.md). The [server](../architecture.md#authority-boundaries) decides identity, access, seats, room state, legal moves, positions and results.

The eight walkthroughs cover [Start](#1-start-with-two-keys), [reload](#2-reload-during-play), [departure](#3-leaving-while-the-model-thinks), [account changes](#4-account-replacement-during-a-turn), [lost AI responses](#5-lost-ai-turn-response), [background updates](#6-telemetry-and-evaluation-during-piece-movement), [room reconnection](#7-socket-lost-just-after-a-human-move) and [replay and rematch](#8-completion-replay-and-rematch).

## Module map

Each name below is a directory directly under `apps/web/src/`. Its only cross-module entry is `index.ts`, except for the optional route declaration below. The table defines each module's public API and permitted local imports. A module may also import its own files. Use the libraries assigned by ADR-0023 for each responsibility.

| Module        | Responsibility and public interface                                                                                                                                                                                              | May import                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `app`         | `mount`, `createAppRouter` for production and memory-history tests. Owns startup, routes, visit lifetimes, handoffs, shell, focus, scroll, theme and error boundaries. Supplies typed links and navigation callbacks to screens. | `identity`, `ui`, `i18n`, lazy `account`, `credentials`, `history`, `game`, `ai`, `rooms` |
| `identity`    | `observe`, `verify`, `profileOptions`, `bootstrapGuest`, `retire`. Exposes an authority-bound `Scope` with client, QueryClient, signal and `isCurrent()`.                                                                        | None                                                                                      |
| `account`     | `AuthPage`, `Onboarding`, `AccountPage`. Owns email and OAuth flows, profile edits, sign-out and deletion. Reports outcomes for re-observation and navigation.                                                                   | `identity`, `ui`, `i18n`                                                                  |
| `credentials` | `keyListOptions`, `KeySettings`, `CredentialFields`, `createSeatSources`. Masked metadata, opt-in save/revoke/clear and private per-seat credential access.                                                                      | `identity`, `ui`, `i18n`                                                                  |
| `history`     | `historyOptions`, `HistoryPage`. Owns pagination, deletion and confirmation. Reports confirmed removal scope to the app.                                                                                                         | `identity`, `ui`, `i18n`                                                                  |
| `ai`          | `prepareSetup`, `openAi`, `AiView`, `AiStatus`. Owns setup, discovery, both AI modes, control, scheduling, recovery, telemetry, comparison panels and rematch intent.                                                            | `identity`, `credentials`, `game`, `ui`, `i18n`                                           |
| `rooms`       | `RoomEntry`, `openRoom`, `RoomView`, `RoomStatus`. Owns admission, invitations, room HTTP actions, socket synchronization and presence.                                                                                          | `identity`, `game`, `ui`, `i18n`                                                          |
| `game`        | `unfinishedOptions`, `readEntry`, `createSession`, `Stage`, `Replay`, `evict`. Shared acceptance, human and lifecycle commands, board layout, players, moves, analysis binding, terminal reads and export.                       | `board`, lazy `analysis`, `ui`, `i18n`                                                    |
| `board`       | `Board(position, legalMoves, orientation, …)` with move intent and square focus. Renders pieces, keyboard grid, selection, promotion and motion.                                                                                 | `ui`, `i18n`                                                                              |
| `analysis`    | `createAnalysis`, `Evaluation`. Accepts verified history, displayed ply and optional sample read/write functions. Publishes sample changes, exposes engine and saving retries, suspension and disposal.                          | `ui`, `i18n`                                                                              |
| `ui`          | Shared semantic controls, secret input, dialogs, tabs, status and focus primitives with props and callbacks.                                                                                                                     | `i18n`                                                                                    |
| `i18n`        | `initEnglish`, `register`, typed translation and `Intl` formatting. Owns common and startup copy.                                                                                                                                | None                                                                                      |
| `sandbox`     | Optional `routes.ts` descriptor and lazy `openSandbox`, `SandboxView`, `SandboxStatus`. Own guest lifetime, API adapter, recovery and controls.                                                                                  | `game`, `ui`, `i18n`                                                                      |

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

The first import in `main.tsx` is `import "./configure-zod"`. This startup file beside the entry imports only Zod and runs `z.config({ jitless: true })` before any schema is constructed, including schemas in shared packages. Calling it in the body of `main.tsx` after static imports is too late. Then load `styles.css`, optional route data and `app`. Keep the eager route descriptor free of schema construction.

Only `app` knows the typed route tree. It gives screens link elements and navigation callbacks, avoiding an import cycle back to the router.

`app` passes the observed scope to the authorized public mode. The mode calls `game.createSession` with its typed state, a QueryClient and the client operations it needs. `game` accepts those operations directly, so sharing it requires no account or mode imports. The mode returns `{ View, Status, activate, dispose }` to `app`. Both components read the same store. Only typed synchronous transitions write it. Keep network, timer and worker effects separate. Replacing the session on every route match would lose the credential owner. A document-wide game store would keep it alive across unrelated visits.

### Dependency checks for the foundation step

Extend [dependency-cruiser.config.mjs](../../dependency-cruiser.config.mjs) with error rules generated from the table. Use resolved paths, including re-exports, dynamic imports and TypeScript type-only edges (`tsPreCompilationDeps`). Use [dependency-cruiser rules](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md) as follows.

- For each `from.path` matching `apps/web/src/<owner>/`, forbid `to.path` under `apps/web/src/` except the same directory and the exact allowed `<other>/index.ts` paths in `to.pathNot`. Colocated tests and stories may exercise their own internals and use test fixtures. They follow the same public interfaces across modules. Reject unlisted directories, cycles, unresolved imports and outside imports of internals. Only the entry file composes the app. Enforce dashed edges with `to.dynamic: false` as the forbidden case for runtime imports.
- Keep the web bans on Node built-ins, server libraries, API/database code, workspace internals, Stockfish imports and production imports of tests, stories, fixtures or Storybook. Allow public `@neurochess/contracts` types and schemas. Use only `@neurochess/client/presentation` for board and panel helpers. Allow `@neurochess/chess` only for read-only replay in `analysis`, and `@neurochess/client/sandbox` only in the Sandbox adapter.
- Only `identity` imports `createClient` and constructs the public client. Keep the factory private. Pass scoped operations to consumers. Modules handling requests may import client types and errors such as `ApiFailure` and `RoomFailure`. [ESLint](../../eslint.config.mjs) restricts named imports, aliases, namespace imports and re-exports. Dependency-cruiser checks the resolved entrypoint to prevent direct source imports and dynamic imports outside `identity`.
- Deny imports into `sandbox` from outside, except the entry's optional descriptor. Check the Vite glob, enabled/disabled output and missing-directory build separately. A static import graph cannot prove the emitted chunks or which client methods a callback invokes. Use positive and negative import fixtures and browser tests for these boundaries.

## State ownership

| Lifetime and writer                       | State                                                                                                                                                                      | Boundary                                                                                                                                                                                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document · `app` in React                 | Theme, menu and one polite atomic live region. The browser owns full-screen state.                                                                                         | Apply the theme at the document root, including portals. Default to dark on reload. SPA navigation and sign-in keep the choice. Persistence would require another permitted storage key or a profile change.                                        |
| Authority · `identity` in memory          | Observed account ID and session generation or guest, expiry, shared verification, client, cancellation and private QueryClient.                                            | New authority, new objects. The only storage write is `neurochess.account-intent=account` in sessionStorage, cleared on deliberate exit from account intent.                                                                                        |
| Server resources · Query                  | `identity` profile, `credentials` masked list, `history` pages by cursor, `game` unfinished lookup and terminal details, replay and PGN by game ID, version and resource.  | No persistence. The loader and component use the same query options. An unfinished lookup is a return offer, never the playing position. Remove it on creation, admission or game entry.                                                            |
| Visit · `app` in memory                   | Destination, token, cancellation and prepared session handle. `app` also holds one-use handoffs between visits.                                                            | Only validated, non-secret route inputs and safe outcomes enter the router. Keep private records, return targets, keys, controllers and stores out of loader results, errors, router context and history.                                           |
| Session · one Zustand vanilla store       | `game` owns the live snapshot, configuration, capabilities, pending status, recovery and terminal reference. It applies worker events to a separate sample slice.          | Subscribe with [narrow selectors](https://zustand.docs.pmnd.rs/reference/hooks/use-store). `ai` adds readiness, delay, activity and the original report. `rooms` adds viewer, permissions, connection and presence. Effects own handles and timers. |
| Screen · React                            | `game.Stage` owns orientation, panel and replay cursor. `board` owns roving square, selection, promotion and motion. `ai` owns expanded commentary.                        | Keep dialogs, list scroll, playback timer and history pagination local to their controls. Tie selections and confirmations to the accepted game and version.                                                                                        |
| Forms · owning screen                     | [TanStack Form](https://tanstack.com/form/latest/docs/framework/react/guides/reactivity) and Zod own non-secret inputs and validation. `ai` owns catalog results per seat. | Keep seat inputs mounted through reflow. Derive preview rows from form values. After Start render from accepted configuration.                                                                                                                      |
| Isolated page memory · initiating feature | `ai` retains its source closure and controller ID. `account` holds auth inputs and `rooms` holds invitation handles. Command owners retain exact unresolved inputs.        | Expose readiness and operations only. Clear inputs and release references on replacement, submission where applicable, disposal and pagehide. No serialization, analytics, logs or DevTools integration.                                            |

Use uncontrolled secret inputs with imperative clearing. Read passwords only for submission and clear on submit. Read the reset token only on submit and destroy it on success, departure or pagehide. Keep keys, passwords, reset tokens and invitations out of React state and props, Form state, query keys, caches, mutation variables, errors and diagnostics. Use direct client calls for writes. After input, keep a raw key only in its seat closure and current masked field. Supply it only for discovery, inference or an explicit save.

### Identity lifetimes

On an identity-aware route, `identity` first observes `auth.session()`, then binds a separate client to the observed expectation, verification callback, access-loss callback and lifetime signal. Fetch the account profile before gameplay.

Recheck on payload-free BroadcastChannel notifications, focus, pageshow, every 15 seconds and at stale operation boundaries. Share concurrent checks without letting one caller cancel other waiters. Bound immediate rechecks when session and profile race. Refresh onboarding, username and avatar without replacing the scope on profile edits or session renewal. A [new session generation](identity-and-credentials.md#account-sessions) changes authority even for the same account.

On replacement, expiry or revocation synchronously invalidate the scope, hide its subtree, dispose the visit and cancel and clear its QueryClient before resolving another identity. Also retire it on leaving the observed branch. Check the captured scope and applicable visit, game and operation on **every** completion, including late imports, timers and socket frames. Cancellation alone cannot prevent publication.

Use [Query cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation) with the query signal and applicable lifetime. On narrower removal, first block the affected observers and invalidate outstanding reads, then cancel and remove the matching entries. Invalidation alone can redisplay private data. Deleting a game evicts its entire resource family, samples and all history pages. Clearing history covers all terminal families. Reset pagination to newest and refresh without restoring old rows if that read fails. Notify other tabs to recheck access.

- Only a first guest's 401 on the unfinished lookup permits an empty entry. Retire the rejected scope before binding the form or incoming invitation to a fresh guest scope. Serialize bootstrap only on explicit Load models, Start or Join. Never replace a lost seat this way. Account intent with no session requires sign-in or explicit guest continuation.
- A fresh denial, including `PROFILE_REQUIRED` on setup or play, clears the affected state and keys immediately. Resolve onboarding through `identity`. A private 404 ends access to that game. Recheck identity on 401 or mismatch. A stale success cannot undo a denial.
- Profile writes, sign-out and deletion use the displayed account. Start account deletion by clearing private data while retaining only what is needed for the bound request and its outcome. Require its own confirmation and recent sign-in. Only a successful acknowledgement confirms deletion. After intentional auth changes observe afresh.

## Browser routing

`app` builds one [code-based TanStack route tree](https://tanstack.com/router/latest/docs/framework/react/routing/code-based-routing) with pathless parents. Use that tree with browser history in production and memory history in tests. Keep the shell, navigation, route declarations, validation, startup and failure UI eager. Each row names its lazily loaded content. Split heavy subviews inside their owning module.

Before creating history, validate the environment. Scrub reset and invitation fragments, callback fields and auth returns with `replaceState`. Retain only validated values in one-use page memory until the destination takes them. Use the same raw target validator for initial entry and history traversal via `createBrowserHistory({ parseLocation })`. Project an invalid target to an unmatched location in memory, preserving the visible address. A router can collapse an empty path segment before `beforeLoad`. Derive validation and links from the same route definitions. Recheck generated targets and preloads before any observation or request.

Set case-sensitive matching and `trailingSlash: "preserve"`. Apply the [path, UUID and query rules](../reference/browser.md#browser-routes) before matching. Unknown, disabled and invalid paths render **Page unavailable** outside the observed branch, with no discovery or corrective redirect.

### Route tree and reads

`root` supplies the shell and error boundaries. Its children are the pathless `observed` branch, the optional guest branch and the unavailable fallback. Under `observed`, only the two Arena leaves share the pathless `play` layout. Identity and access checks run in `beforeLoad` after full target validation. Loaders prepare authorized data and code and return no records. Preloads may warm code only, with no visit creation, identity changes or handoff consumption.

| Branch and path                                                                                                | Access and entry reads                                                                                                                                                                  | Lazy content                                                               |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `observed / play` · `/`                                                                                        | Guest or onboarded account. Fetch `games.unfinished()` for any public mode. Offer Return to game if occupied. Read masked keys for account setup.                                       | `game` + `ai` setup, account key controls as needed                        |
| `observed / play` · `/games/$gameId`                                                                           | Same access. Fresh `games.getDetails(id)` selects mode except on confirmed Start. Unfinished AI may read masked keys. Read `rooms.read` for room viewers. Terminal games load replay.   | `game` + only `ai` or `rooms` as authorized. Load replay UI on completion. |
| `observed` · `/rooms`                                                                                          | Shared unfinished lookup and return offer. Verified, onboarded account may create. Guests see sign-in and join options.                                                                 | `rooms` entry                                                              |
| `observed` · `/rooms/join`                                                                                     | Anonymous resolution of a supplied code gives only joinable/unavailable. Check identity and unfinished slot before admission. Explicit Join for a guest or verified, onboarded account. | `rooms` entry                                                              |
| `observed` · `/history`                                                                                        | Onboarded account, newest 20 summaries. Guests get guidance without a history request.                                                                                                  | `history`                                                                  |
| `observed` · `/account`, `/account/credentials`                                                                | Account even before onboarding. Read profile, additionally masked metadata on the credentials route. Guests get sign-in guidance.                                                       | `account` profile or `credentials` settings                                |
| `observed` · `/auth/sign-up`, `/auth/sign-in`, `/auth/verify`, `/auth/forgot-password`, `/auth/reset-password` | Public forms. Observe session for account context. No token submission, resend or authentication in loaders.                                                                            | `account` auth screens                                                     |
| Optional · `/sandbox`, `/sandbox/games/$gameId`                                                                | Own guest-only reads, no public observer. [Sandbox rules](#sandbox-web-client) below.                                                                                                   | Enabled descriptor's dynamic import                                        |
| Unmatched                                                                                                      | No session or API reads. Test-only routes stay out of production.                                                                                                                       | Eager fallback                                                             |

If a protected task needs a username, render shared `account.Onboarding` instead of loading the feature. Keep the validated return in memory. Auth completion replaces its entry. Allow only the [public return destinations](../reference/browser.md#browser-routes), default to `/` and return OAuth there. Verification and password reset require explicit sign-in. Explain guest separation and invitation loss before leaving.

Use [Query options in loaders and components](https://tanstack.com/router/latest/docs/framework/react/guide/external-data-loading). Use `fetchQuery` with `staleTime: 0` on access-sensitive entry and subscribe without a duplicate mount refetch. Order reads by scope and resource generation. `game.readEntry` delivers live details directly to the session and terminal details directly to Query. It never caches a competing live snapshot. Router cancellation detaches a waiting loader. Only the owning lifetime cancels shared work. Keep credentials settings, room admission and replay controls behind separate lazy imports inside the shared entries.

### Game entry

`app` keeps one current visit outside React. Subscribe once to [router events](https://github.com/TanStack/router/blob/main/docs/router/guide/router-events.md) before mounting the provider. On `onBeforeNavigate`, compare the validated target with the current visit, including a pending destination, before deciding to retire it.

- A same-entry refresh keeps the visit. When only the native skip fragment changes on the same path and query, preserve the form, session, keys and control in both directions, including Back and Forward. Skip entry reads and recovery Pause. Native anchors can leave `history.state` null. Return valid router history state from `parseLocation` even then. The entry key can change on each traversal, so check for this fragment-only change before comparing keys.
- A confirmed creation uses the [Start handoff](#start-handoff) below. Any other page change ends the visit. Back to an earlier visit of the same URL gets a fresh token. Neither a fragment nor a history key can revive a retired session.

Prepare once per token. Deduplicate pending preparation, discard superseded work and publish only to the matching visit. The shell and play layout subscribe to the stable handle via [`useSyncExternalStore`](https://react.dev/reference/react/useSyncExternalStore). They render its `Status` and `View` only for a matching visit. Only the committed leaf for that destination activates its prepared session. Capture its visit in the effect, never look up a replacement session in the deferred callback. A repeated read may refresh permissions and newer authorized data. It cannot reinitialize the visit, roll back state, reset keys or start work on a turn. A null configuration has no public play mode. On an authorized mode mismatch, offer an explicit link only if the correct branch is enabled.

#### Start handoff

Only a validated creation response (201) can authorize this transition. Immediately before navigation, the mode asks `app` to register a one-use handoff in memory for the current authority, source visit, session and exact destination including the game ID. Arena replaces setup. Sandbox pushes its game path. Both preserve scroll.

On the matching navigation, consume the handoff once and retarget the existing visit. The destination loader reuses the accepted session without an entry read. The committed leaf skips recovery for that session. Never put the handoff in history. A mismatched, failed or superseded navigation discards it and retires the source. Discovery, creation conflicts and uncertain replies never qualify.

#### 1. Start with two keys

1. At `/`, `ai.prepareSetup` creates the session and its single `credentials.createSeatSources()` closure. Each AI seat has one provider and either a tab key or a deliberately selected matching saved reference. Load models per seat on request. Check `ok` even on HTTP 200 and validate parameters against the chosen model. A provider, key or source change invalidates obsolete discovery and dependent selections. When [a seat becomes human](../interaction.md#ai-setup), `ai` cancels its discovery, rejects late results and resets only that seat's fields and source. Removing the local selection never revokes a saved key.
2. Start locks creation synchronously. After validating the 201 for this operation and authority, `ai` accepts the active snapshot and configuration, claims the initial controller with a page UUID and starts heartbeats. No key enters configuration. A failed claim requires explicit recovery of the existing game.
3. Use the Start handoff with `navigate({ replace: true, resetScroll: false, … })`. Keep both sources and the same controller. After successful navigation the original Start action, if still current, dispatches the opening AI move or waits for the human. No second acquisition, Resume or recovery Pause runs. [Pause and Stop](#ai-game-session) work immediately without waiting for `games.getDetails` or the first turn response.
4. `app` keeps `AiView` in the pathless parent beside the leaf outlet. Keep the shell header and [React positions](https://react.dev/learn/preserving-and-resetting-state) of the far player, board, near player and primary action slot stable. Key `game.Stage` by visit only. Reserve space for turn labels and center the replacement action at the same desktop coordinates. Swap the right column from setup to details. Keep lazy content and pending fallbacks inside slots. A pair of complete leaf pages would remount the board even with a shared store. On removal of the activated Start, focus the current square only if the user has not moved focus.

A lost or withheld Start reply or slot conflict never qualifies for the handoff. Drop the setup keys and follow [Start reconciliation](../reference/frontend-integration.md#game-commands) in the original scope. Opening the identified game creates a fresh visit.

#### 2. Reload during play

A new document has no handoff. After authorization and the private read, `ai.openAi` publishes the accepted unfinished position with movement and scheduling blocked. The committed game leaf schedules `activate` with `setTimeout(…, 0)`. Its effect cleanup clears the timer. The first [StrictMode setup and cleanup](https://react.dev/reference/react/StrictMode) therefore send nothing. Cleanup of the effect does not own session disposal.

The surviving task checks the live visit, authority and game, then synchronously changes `awaitingEntry` to `recovering` **before** the first await. Only that transition sends one Pause at the accepted version without `controllerId`, even for an already paused game, a human turn or false recovery flags. Replayed effects, remounts and repeated loaders cannot consume it again. On success show the paused board and **Restore keys** with no focus or scroll change. Conflicts and lost acknowledgements enter explicit recovery below. This guarantees one initial dispatch per committed visit, never exactly-once network delivery.

The same entry path selects a socket for an unfinished room and read-only replay for a terminal game. Opening a game has no other gameplay side effect. Render, preload, focus, Query refresh and socket restoration never initiate a turn.

#### 3. Leaving while the model thinks

On the first different destination without the matching handoff, `app` retires the source **before** waiting for guards, loaders, code or unmount. Revoke the token and call idempotent `dispose`. Abort requests, evict visit-owned queries, clear secret inputs and private data, stop timers and heartbeats, close sockets and terminate analysis. The still-mounted layout shows neutral pending content with navigation. The old response is ignored. Waiting for component cleanup would leave a controller alive behind a slow read.

Remember the retired source entry until `onRendered` confirms a different destination. If navigation fails or Back cancels it first, leave that entry inactive and show an explicit Return to game action. Only that action creates a fresh recovery visit. Back after a successful departure is ordinary re-entry. A cancelled request cannot undo a provider charge or server commit. The [lease](games.md#ai-controller-presence-and-recovery) covers absence without an unload write.

Use the same disposal on fatal failure, root teardown and `pagehide`. Clear pending handoffs, cancel identity observation and drop private caches on pagehide. A persisted `pageshow` revalidates the URL and observes identity afresh before re-entry by mode. A merely hidden tab suspends analysis independently.

### Navigation and errors

Use router links and push by default. Use native navigation for validated OAuth departure, fatal reload, hash focus, static documents and file delivery. Keep [legal HTML entries](../reference/browser.md#static-legal-pages), [license and source downloads](../licensing.md#website-source-offer) and engine distribution in the web build outside the route tree. Legal pages work without JavaScript. Footer links open separately.

Give each page localized metadata. On explicit page changes focus the single main region after render. Set native history scroll restoration to manual. `app` records offsets by entry key in a bounded document-memory map and restores them on Back/Forward after target content renders. Use focus without scrolling and avoid router scroll resets on handoffs or same-page updates. Never record private paths. Follow the [command focus exceptions](../interaction.md#focus-during-commands).

Keep expected failures local. Route failures contain only bounded, localized codes. Use plain dynamic `import()` for route modules and `React.lazy` for deferred components. Catch failed imports in an eagerly loaded boundary that keeps navigation and an explicit Reload action usable. A missing chunk never reloads the document automatically or writes a retry marker. Report a render failure through React's error handling without printing or displaying the caught value.

### 4. Account replacement during a turn

A cross-tab signal prompts `identity.verify`. On a changed account or generation, `identity` retires the authority and `app` immediately removes the visit and header status. `ai` stops renewal and dispatch and drops both sources. The user sees neutral session checking, then onboarding, sign-in guidance or a freshly authorized view. The late turn cannot populate the new scope. A notification alone never opens or recovers a game for the replacement account. Sign-in never transfers a guest game.

## HTTP transport

Use [the typed client](../reference/frontend-integration.md) for credentialed no-store requests with `referrerPolicy: "no-referrer"`, validated JSON and room frames. Combine caller and lifetime cancellation, including waits for verification. Follow the [client deadlines and recovery rules](../reference/frontend-integration.md#reconciliation-and-retries). The separate Sandbox transport uses the ordinary 10-second deadline.

Retain only validated status, codes, process-local request IDs, cooldowns and authorized conflict data. Never display server prose. Check verification phase before treating a write as dispatched.

## AI game session

`ai` owns the execution loop. Use the same eligibility checks in selectors and synchronously on intent. Lock the operation before React renders the pending state.

Every successful `games.getDetails` read supplies [viewer capabilities](../reference/http-api.md#game-capabilities) for AI play. Creation, controller and turn responses omit them. Use the accepted snapshot, configuration and current session for the following decisions. Respect a current explicit denial. The server checks every command.

| Action                        | Eligibility in an authorized AI session                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pause, Stop, self-resignation | No capability read or key is required. Pause active play or interrupt this tab's pending Step. The owner may stop an unfinished game. Only the configured human may resign their own color, including off-turn or paused. Keep these actions available during inference.                                                                                |
| Human move                    | No capability read is required. Accept only the configured human's active turn, a move from `legalMoves` and settled command and recovery state.                                                                                                                                                                                                        |
| Automatic AI turn             | Only an acknowledged Start or Resume starts continuous play. On the opening turn and after each acknowledged move, require active play, the configured AI to move, its source ready, live control, settled recovery and no unresolved operation. A missing `canRequestAiTurn` does not block this sequence. A read alone can never start or restart it. |
| Resume and Next move          | Require a paused game and current `canResume` or `canStep` respectively. Keep the corresponding action disabled while its flag is missing. Recovery Pause remains independent of these flags.                                                                                                                                                           |

Discard capabilities on authority or revision change. Refresh details after a pause, Step or conflict to update dependent controls. A reservation can change at the same version. Retire earlier reads and pre-dispatch availability when starting a turn or Step. Order responses by request generation and block Resume, Step and automatic dispatch during outstanding or blocked execution.

- Renew according to the [controller schedule](games.md#ai-controller-presence-and-recovery) with the latest accepted snapshot, including during inference, human turns and ordinary Pause. Never overlap heartbeats or treat them as turn acknowledgements. Failed acquisition or renewal stops dispatch and beats. Explain busy or lost control and require explicit recovery.
- Run at most one inference. Send only the current AI seat's source, command and controller through `games.turn`. Wait for the complete accepted response and selected [delay](../interaction.md#game-screens) before the next active AI request. AI White opens against human Black. On a human turn wait for the accepted human move. Never submit a human move or resignation for an AI.
- Pause with the controller, confirmed Stop (`abort`) and confirmed human self-resignation use a separate, serialized command path. Stop scheduling on intent. Acceptance invalidates the old inference. Ordinary Pause keeps keys and details.
- Resume and Next move need ready sources, settled recovery and no unresolved operation. Acquire or confirm control and recheck eligibility. Resume sends one lifecycle request before continuous play. Next move requires the AI to move and `capabilities.canStep`. Send one `step: true` turn directly and stay paused unless terminal.
- The API owns [invalid-output retries](games.md#ai-failure-policy-and-invocation-records). Use [confirmed pause causes](../reference/http-api.md#pause-reason) for [feedback and continuation](../interaction.md#game-state-and-recovery). Re-read the committed pause after `AI_PARAMETERS_INVALID`. Never infer a provider failure from a lost reply.

`credentials` refreshes masked metadata after writes, on focus/pageshow, cross-tab signals and every 15 seconds while needed. Retain the previous display during a check. Never auto-select a saved key. Fence older reads on revoke/clear, invalidate removed choices and respect [in-flight revocation](../product.md#saved-credential-use-and-revocation). Saving requires separate unchecked opt-in. Clear submitted plaintext even on uncertainty and reconcile the original save UUID against metadata before explicit retry.

Keep [recovery fields mounted](https://base-ui.com/react/components/dialog) for the paused revision under the same credential owner. Revalidate the source and provider on continuation. Follow the [dialog, consent and clearing rules](../interaction.md#credential-and-telemetry-rules).

### 5. Lost AI turn response

`ai` marks the turn or Step uncertain. Block the scheduler, heartbeats and telemetry polls. Preserve the last accepted board. Neither a focus event nor an already pending read can settle the command.

Only **Synchronize and pause** starts the [turn recovery sequence](../reference/frontend-integration.md#lost-ai-turn-response). Never resend inference. Keep continuation blocked until recovery succeeds and the viewer explicitly requests a new action.

## Uncertain commands

`game` serializes human moves and lifecycle decisions for the modes. The AI inference path is independent so a lifecycle request can interrupt it. Reserve the operation before any await, using the aggregate version, never ply, and a fresh UUID. Accept only the current game, request and nondecreasing version. Use `GameCommandApi` operations where shared, with the appropriate bound client. The HTTP command and a synchronized room frame feed the same acceptance logic.

- Only `legalMoves` supplies UCI sources, destinations and promotion suffixes. Keep the accepted position while pending. Rejection requires an authorized read before further movement. On read failure leave inspection available and play blocked.
- On `GAME_CONFLICT`, adopt the complete authorized current snapshot without regressing, retire the rejected operation, clear stale selection, promotion and confirmations, and refresh permissions. Other 409s supply no position. Never rebase a move or destructive action. A new Stop, resignation or closure needs new confirmation.
- After an unconfirmed move or lifecycle action, retain its exact inputs, block AI dispatch and renewal if present, and read the authorized position. An unchanged version cannot exclude a late commit. Keep new commands blocked and allow only explicit identical retry with the same UUID, version and payload, subject to current access and synchronization. A newer revision retires the old operation. AI continuation after uncertainty still requires a recovery fence. Creation and inference have the distinct rules above.

## The Quiet game view

`app` renders the active mode's status component in the header slot. It selects lifecycle, activity and connection separately from the same store used by controls. Setup and non-game pages show session status instead. Navigation highlights Arena or Private rooms by authorized mode. Copying that status into shell state could show the previous game while navigation is pending.

Use one responsive tree for the [Quiet layout](../design-system.md#layout) and [game interaction](../interaction.md#game-screens). Retain the shell actions, board, seat forms, focus, open panels and pending promotion across reflow. A new visit starts on **Moves**. Keep the selected panel through updates and completion. The mockup state picker is a preview tool.

### 6. Telemetry and evaluation during piece movement

1. `game` publishes an accepted move and selects stable board props, keeping references when only metadata changes. `Board` takes props and uses the presentation FEN parser. Its movement depends on the accepted move or replay step, independent of rerenders. A version bump alone causes no movement. Orient White toward the observer and the viewer's own color toward a player. A flip only changes presentation. A later move interrupts motion. No command waits for it.
2. `ai` serializes [telemetry reads](../reference/frontend-integration.md#telemetry-and-cost) during unfinished play. Keep the exact last report in its session slice. Query's default [structural sharing](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults) can change object identity and lose the client's revision association. Stop polling on uncertainty or loss of access.
3. Keep the last successful coverage boundary across revisions. Cancel obsolete reads, drop old replay and export data, label stale totals and leave new plies pending. A report ahead of the board cannot bypass the [uncertain turn](#5-lost-ai-turn-response) block.
4. `analysis` emits a verified sample for its history prefix. `game` updates only the sample slice. Panels and graph update while the same board finishes its movement.

Keep one lazy worker and scheduler per authorized view. Verify each growing history once using read-only `replayPositions`, yielding every eight positions or eight milliseconds, whichever comes first. Bind results to the [exact request](analysis.md#sample-identity-and-scores). Follow [scheduling and disposal](analysis.md#scheduling-and-lifetime) and [private persistence](analysis.md#private-persistence-and-replacement). Neither engine nor saving retries can block or restart play.

## Private rooms

`rooms` uses HTTP for [admission and invitation changes](../reference/frontend-integration.md#private-human-versus-human). Keep unresolved inputs in the visit for [explicit retries](../reference/frontend-integration.md#game-commands). Never put invitations in API URLs or auth returns.

Clear an incoming code on Join success, departure, pagehide or identity change. Re-entry after sign-in or onboarding requires reopening or pasting it. On successful Create or Join, `app` pushes the canonical game path. `rooms` hands the accepted room and any issued code to that exact visit in memory. Check authority and destination before adoption and clear the entry reference in a microtask after the committed view takes ownership, so StrictMode setup can repeat safely. Discard an unclaimed handoff on failure or departure. A lost issuance cannot be read back. Only the waiting owner can explicitly replace or revoke it. Discard the sharing value on replacement, revocation or admission.

For an unfinished room, after `rooms.read` start the socket on committed entry. Waiting is a paused room with an empty seat, distinct from an offline opponent. Use the current viewer's color and permissions. Only the owner can close, and only seated players in a joined game can resign themselves. No AI controls, credentials, provider calls, Pause or disconnect forfeiture.

### 7. Socket lost just after a human move

- `game` locks the move and sends it once over HTTP. On disconnect `rooms` retires that connection, clears presence and blocks commands. Preserve the last authorized position with a reconnect warning. The HTTP operation belongs to the visit, independent of the socket. A valid reply can advance the board without unlocking the connection. Keep actions disabled until the synchronized room permissions cover that revision.
- Use one failure path for timeout, malformed frames, error plus disconnect and revision mismatch. Apply the [room timers and retry schedule](rooms.md#browser-room-reconnection) to `rooms.connect`, including verification. Synchronous invalid input cancels the timer without retry.
- Only a full, nonregressing `snapshot` on the current connection synchronizes and resets backoff. Ignore retired frames. Accept full updates monotonically, including equal-version anonymization and permission changes. Check revision messages against the accepted version. Track presence sequence per connection. Opponent presence grants or removes no rights.
- If the move reply was lost, a newer snapshot retires that command. At the same version keep it unresolved and offer identical retry only after synchronization. Never resend on reconnect. A terminal update ends the subscription. `access_lost` stops reconnects and clears the private view.

## 8. Completion, replay and rematch

On the first accepted terminal revision `game` stops command execution. `ai` stops inference, beats and polling and clears sources, or `rooms` closes the socket and erases invitations. Keep the authorized visit, analysis and panel selection. Publish the complete final resource to the scoped QueryClient, then replace the live store branch with its terminal key. Pin that resource until visit disposal and evict it on departure or access loss. The header and board resolve the same final record. There is no independently writable final snapshot in Zustand. A direct terminal entry takes this path immediately, without a lease, socket or credentials.

`game.Replay` uses the validated `games.replay` archive. AI also refreshes telemetry. Retain the final result, reason and board if the archive needs Retry. `Stage` initializes its cursor once and shares a selection callback between transport controls, the SAN list and the graph. Pass the selected ply to the mode's details and analysis. Resolve ply zero from `initialFen` and later positions from recorded FENs.

The local playback timer follows [replay controls and focus](../interaction.md#replay). Dispose it with the view. Keep playback separate from the live AI scheduler and the game lifecycle.

Fetch `games.pgn` on demand. Verify game and version against the accepted resource and replay. Copy and UTF-8 download use identical canonical text, including `*` for an aborted game, with selectable fallback when clipboard access fails. Rooms offer New private room or Join another room according to eligibility.

For **Set up a rematch**, `ai` projects only mode, colors, providers, model IDs and advanced settings. `app` holds the [one-use draft](../product.md#ai-rematch) for the same authority and next setup visit. **Start with different settings** transfers nothing. Both replace the terminal path with `/` and dispose the terminal visit. Drop the draft on mismatch, cancellation, access failure, entry error or an occupied slot. Otherwise consume it once, focus setup and show pending models. Choose sources again and reload each catalog. Require correction or explicit resolution of unsupported choices before a new Start. The previous game remains unchanged.

## Sandbox web client

`main.tsx` uses one literal [Vite glob](https://vite.dev/guide/features.html#glob-import), `import.meta.glob('./sandbox/routes.ts', { eager: true, import: 'default' })`. Pass its optional value to `app`. The side-effect-free descriptor exports path validation, link builders, navigation metadata and `() => import('./index')` only under the literal [build flag](../development.md#environment-contract) `import.meta.env.SANDBOX_ENABLED === "true"`. Otherwise it exports no contribution. No public module names a Sandbox route. Deleting the directory leaves an empty match, even with the flag set. A direct import would still need the file to resolve.

The enabled module owns its independent guest-only scope and QueryClient, using the existing guest cookie and [separate slot](../decisions/0012-independent-sandbox-game-slot.md). One adapter declares the endpoints and implements `GameCommandApi` using the transport and full-history validators from `@neurochess/client/sandbox`. No account observation, providers, sockets or account persistence. Show service readiness separately from access. Entry reads readiness and an unfinished game or a private snapshot.

- **Confirmed Start.** Only explicit Start bootstraps a guest. On a validated 201, accept the active version-zero snapshot and register the [Start handoff](#start-handoff) before pushing `/sandbox/games/$gameId`. Keep the same guest session and enable the first legal move immediately. Skip the entry read and recovery Pause. New game preserves the old URL for Back.
- **Recovery.** Discovery replaces the entry with the existing game path. Discovery, reload, reopening and creation conflicts use ordinary recovery. After commit, pause an active game with the same versioned command as the Pause control. Reconcile active conflicts for at most three automatic attempts, then require Retry recovery. Keep an uncertain command for identical explicit retry. A paused snapshot needs no write. Never enable a recovered active snapshot. Require explicit Resume.

Both colors use the shared board, [uncertain commands](#uncertain-commands), terminal replay and PGN verification. Access loss clears everything to preview and requires explicit fresh Start. Follow the [Sandbox walkthrough](../reference/browser.md#sandbox-ui).

## Localization and tests

- Bundle typed English with English fallback, no detection or language selector. Keep common messages in `i18n/en.ts`, static legal text in `i18n/legal-en.ts` and each feature's namespace in its own `en.ts`. [Register](https://www.i18next.com/overview/api#addresourcebundle) each namespace with its chunk. Augment resource types at the owner so `i18n` never imports features. Translate complete messages, metadata, configuration failures, fatal screens, board labels and announcements. Keep domain and transport output language-neutral.
- Colocate `*.test.ts` with logic and keep router tests in `app`. Put shared web test setup, fixtures and helpers in `apps/web/test/`, outside the module map. Only tests and stories may use them from `src/`. Keep fixtures used by stories browser-safe.
- Use Vitest in Node with deterministic clocks, delayed clients and the production route tree. Test every numbered transition, especially late results, same-version changes, controller races and command counts.
- Colocate `*.stories.tsx` with shared and game components. Use synthetic fixtures, both themes and role/name interactions in Storybook and Vitest Browser Mode. Exercise promotion, focus, paused recovery, missing data, reduced motion and long translations. Test that moves, check, connection and results are announced once, without streaming metrics.
- Use Playwright Test in `test/e2e` for the three modes, real navigation, storage, account replacement, competing tabs, reconnection and access denial. Include real browser Back during and after loading. Use axe-core plus manual keyboard, reader and phone checks under the [testing matrix](../reference/testing.md) and [interaction acceptance criteria](../interaction.md#accessibility-and-acceptance).

For browser regressions, verify that link hover and focus issue no API requests. Hold the first AI response open and check Pause and Stop before any details read. Follow the skip link, then Back and Forward, without losing control or sending Pause. Check that replay navigation and visibility changes stop playback without gameplay requests.

When Sandbox is included, assert zero recovery pauses after a fresh Start and one on reload while active. Always check the [disabled and missing-module builds](#sandbox-web-client). In production, check startup for CSP violations and simulate a missing route chunk. Navigation and manual Reload must remain usable with no automatic reload or extra storage key.

## Dependency limits

Check each runtime addition before adopting it and measure the production output afterwards.

- Test runtime scripts and styles against the [current CSP](#production-csp). Flag any features that need a different policy or a workaround.
- Split charts from the rest of analysis and fetch the engine only for authorized computation. Review the [initial JavaScript and CSS sizes](../reference/browser.md#responsive-layouts-and-performance-budgets) when adding dependencies.
- The license must allow distribution with a GPL-3.0-only application under the [licensing policy](../licensing.md). Add each bundled package, font or artwork to the [third-party notices](../../THIRD_PARTY_NOTICES.md) with its source archive.
- Self-host runtime dependencies, fonts, artwork and engine assets. Provider avatars follow the [existing image policy](../operations.md#browser-and-response-security).

### Production CSP

The production Content Security Policy for the redesign remains open. Use the [current Caddy headers](../../deploy/Caddyfile) as a baseline while building the screens. They block inline scripts and style blocks.

Before release, compare these options using the components the app actually ships.

| Approach                                                                                                                                               | Benefit                                                  | Cost                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------- |
| Keep the current policy                                                                                                                                | Limits style injection and works with static HTML        | Some components need the adjustments below                                  |
| Allow [hashes for fixed style blocks](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src)           | Permits specific CSS without changing HTML delivery      | Every change to the CSS requires a matching hash                            |
| Use [per-response nonces](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP#nonces)                                                         | Supports dynamic styles in libraries that accept a nonce | Requires generating matching headers and HTML for each response             |
| Allow inline [style elements](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src-elem) more broadly | Reduces the need for library overrides                   | Allows more injected CSS, including styles the application did not generate |

Evaluate script permissions separately. Test the candidate policy with the UI, Stockfish worker, authentication and room connections in the [production rehearsal](../operations.md#browser-and-response-security). Record the choice and its trade-offs with the deployment policy.

### Library defaults to change

Confirm these settings in the production build. Keep using [semantic theme roles](../design-system.md#theme-and-component-rules), with the default palette disabled.

| Library         | Default                                                                                                                                  | Required here                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TanStack Query  | Retries a failed read three times                                                                                                        | Set `retry: false` for queries and mutations, disable `retryOnMount`, respect cooldowns and offer explicit Retry                                                         |
| TanStack Query  | Pauses work while the browser is offline and sends it after reconnecting                                                                 | Set `networkMode: "always"`, so no command leaves later than the user expects                                                                                            |
| TanStack Query  | Keeps the variables of a mutation in its cache                                                                                           | Never pass a provider key, password, reset token or invitation as a variable                                                                                             |
| TanStack Router | Keeps preloaded route data for 30 seconds                                                                                                | Set `defaultPreloadStaleTime: 0`, `defaultPreload: false` and `defaultGcTime: 0`. Query decides freshness                                                                |
| TanStack Query  | Can refetch on mount, focus or reconnect                                                                                                 | Disable these triggers for private reads. Owners schedule the checks above and observe backoff                                                                           |
| TanStack Router | Built-in [scroll restoration](https://tanstack.com/router/latest/docs/framework/react/guide/scroll-restoration) can write sessionStorage | Keep `scrollRestoration: false` and restore offsets from memory                                                                                                          |
| TanStack Router | `lazyRouteComponent` can write `tanstack_router_reload:…` to sessionStorage and reload on a missing chunk                                | Do not use this helper directly or through generated code. Use [dynamic imports and explicit reload](#navigation-and-errors)                                             |
| Zod             | Constructing an object schema can probe `new Function` and trigger a [CSP violation](../operations.md#browser-and-response-security)     | Import `./configure-zod` first to set `jitless: true` before any schema or contract imports                                                                              |
| Motion          | Ignores the reduced-motion preference                                                                                                    | Set [MotionConfig](https://motion.dev/docs/react-accessibility) to `reducedMotion="user"`. Use `motion-safe:` and finish active motion immediately on preference changes |

The following adjustments support the current CSP. Revisit them when choosing the release policy.

| Library          | Default                                                                    | Option under the current CSP                                                                                                               |
| ---------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Base UI          | Inserts a `<style>` in scroll areas and aligned select popups              | Wrap the app in [CSPProvider](https://base-ui.com/react/utils/csp-provider) with `disableStyleElements` and style these parts in the theme |
| shadcn/ui Charts | Inserts a `<style>` when the configuration gives a series a color or theme | Leave both out and take series colors from the theme                                                                                       |
| Motion           | `AnimatePresence` inserts a `<style>` in `popLayout` mode                  | Use a presence mode that avoids runtime style elements                                                                                     |

# Browser integration reference

Use this reference when changing route data, page lifetimes, gameplay presentation or local analysis. Start with the [development guide](../development.md), and keep transport behavior aligned with the [HTTP and WebSocket reference](http-api.md). Test setup and release matrices are in the [testing reference](testing.md).

## Browser routes

`main.tsx` validates the environment, consumes auth callback/reset input, constructs one `createBrowserRouter`, and mounts `RouterProvider` from `react-router/dom` inside the startup error boundary. Add application routes in `app/routes.tsx`; use `Link` or router navigation for local destinations and the pure `routing/route-urls.ts` builders for game/auth links. Test the same tree with `createMemoryRouter` rather than maintaining a parallel route table.

Arena setup is `/`; its live/recovery/replay route is `/games/<uuid>`. Sandbox uses `/sandbox` and `/sandbox/games/<uuid>`. Route segments are case-sensitive. UUIDs accept either case and are validated to lowercase for requests; generated paths use lowercase UUIDs without trailing slashes. A single trailing slash is accepted without a normalization redirect. Missing/malformed IDs, encoded separators, extra segments, legacy `game` queries on entry routes, and mixed path/query game targets show unavailable without application requests. Old query links are deliberately unsupported and never translated or redirected.

Ordinary links push history. Arena creation replaces setup, and both AI replay setup actions replace the terminal Arena path with `/`. Only **Set up a rematch** hands the next setup entry a draft in page memory. The setup skip link focuses main and gets its own router history key so Back can distinguish the current form from an earlier visit to the same URL. Sandbox creation pushes a game path; discovery at `/sandbox` replaces the entry path. Auth completion replaces its entry. Public auth returns allow only `/`, `/history`, `/rooms`, `/rooms/join`, or one validated `/games/<uuid>` path without a query, fragment, extra segment, or trailing slash; invalid targets fall back to `/`. Invitations are never part of an auth return. Sandbox is outside that allowlist.

Keep route handoffs in page memory. The [browser architecture](../architecture/browser.md#browser-routing) defines identity, invalidation and departure behavior. Never put secrets, invitations, private game records or auth return targets in browser history state or scroll storage.

Static hosting must return the web HTML for these document paths while preserving assets and the separate API origin. Do not proxy all `/games/*` or `/sandbox/*` web requests to the API. Verify the selected host's fallback at deployment. Roll back only to a frontend that supports canonical paths, or use a forward fix; an older frontend cannot open newly shared game links even with HTML fallback.

After building, stop development and preview servers. `npm run smoke` starts the built API and Vite preview using the [local API environment and migrated database](testing.md#fresh-install-and-migration-acceptance). It checks that canonical Arena/Sandbox game paths, account/auth/History and unknown paths return the same SPA HTML without redirects. Emitted scripts/styles retain their asset types and missing assets requested with a non-HTML Accept header return 404. Overlapping private paths on the API origin must still return JSON authorization/not-found responses even with an HTML Accept header.

Vite preview's generic fallback also returns HTML for missing asset URLs when Accept permits HTML or `*/*`. The [production Caddy artifact and rehearsal](../operations.md#probes-and-acceptance) exclude static asset paths from fallback regardless of Accept and verify document routes, MIME/cache behavior and the separate JSON API origin. `npm run smoke` remains the local preview check; it does not establish live-host deployment behavior.

### Static legal pages

Public legal documents are separate Vite HTML entries at `/privacy.html` and
`/terms.html`, rendered at build time by `apps/web/legal-pages.ts` from
`src/i18n/legal-en.ts`. They use the shared theme and need neither JavaScript,
an account, nor the API. The common footer opens them in a separate tab to retain
the current game's page lifetime; the homepage also exposes them without JavaScript.
Keep their copy aligned with actual data practices, operator/contact details,
and provider arrangements. These static documents are not React Router routes.

### Extending routes

1. Register a case-sensitive leaf in `app/routes.tsx` with page metadata, a feature-owned route component, and a `route-data.ts` loader/action. Preserve literal build gates and lazy module boundaries for development features.
2. Validate URL parameters and action intents before requests. Resolve identity inside each protected leaf, pass cancellation through the validated clients, and return generation-scoped, bounded values. Keep secrets and return destinations out of router results/history state.
3. Pass committed loader data to screen adapters. Require loader revalidation for entry retries; retain controller reads only for explicit command reconciliation, provider discovery, telemetry, replay and PGN. A canceled request never proves a write failed.
4. Preserve shared game owners, creation handoffs and pending-departure cleanup. Define revalidation by cause so metadata/action refreshes cannot repeat recovery or reset live keys.
   Use `routing/use-game-route-controller.ts` and the shared lifetime/navigation services. Keep bootstrap auth callback handling in `auth/auth-entry.ts` and page-shell components in `shell/`.
5. Exercise the actual tree with `renderApp` and `createMemoryRouter`, then cover native link/history/focus behavior on the application routes in Playwright. Use `renderLocalized` for isolated presentation tests. Test-only routes remain outside the production tree and module graph.

### Public identity and authentication data

Public leaf loaders and actions use `routing/route-runtime.ts` through the shared helpers in `routing/route-data.ts`. Resolve identity in every protected leaf before private work; parent loaders run independently. `auth/route-data.ts` owns `/auth/*` actions, and `profile/route-data.ts` owns the `/account` loader/action. Account and credential management allow incomplete profiles, while gameplay and History retain shared onboarding. Unknown, invalid, disabled and Sandbox routes must not start public identity observation.

Use `strictFormIntent` with strict schemas for account mutations, `routeAction` for action lifetimes and expected-account resolution, and `FencedResults` when acknowledged writes must clear issued data or invalidate older reads. Keep endpoint error classification in the feature and adopt the settled generation only for an intentional identity transition. History and Credentials use `selfPostRevalidation` because their screens explicitly reconcile writes. See the [routing architecture](../architecture/browser.md#browser-routing) for ownership and cache guarantees.

The runtime lives with the router, independently of React effect replay. Dispose the router when removing its provider; the application test renderer does both on unmount. Mode layouts adopt handoffs during layout and start entry work after commit, so StrictMode replay can cancel before a recovery command is dispatched. Owners registering during a pending departure must observe that destination immediately.

Use the [identity lifetime rules](../architecture/identity-and-credentials.md#authentication-and-guest-sessions) for observation and stale-account checks. Keep passwords in bounded form/request memory. Clear them after submission and reset forms on identity changes and pagehide. Read the reset token from its bootstrap closure only on submit. Destroy it after success, departure or pagehide. OAuth leaves through the validated provider URL.

### Arena entry data

Open `/` for AI setup. The Arena and Private rooms entries both offer a return to an unfinished game in any of the [public modes](../product.md#game-modes). A first guest visit does not create a session. Setup and unfinished AI play can read masked account key metadata. See [route ownership and revalidation](../architecture/browser.md#browser-routing) before changing these reads.

Configure White and Black independently, or choose a human color and configure only the opponent. Start preserves the controller and credentials through the canonical URL change. Use Pause/Resume, Next move on an eligible paused AI turn, and Delay between moves for pacing. Stop requires confirmation. Only the human seat can resign against AI.

On return, use [recovery by mode](../product.md#recovery-by-mode). The authorized server mode determines the game view. A wrong-mode link between Arena and enabled Sandbox offers a link to the correct path without silently switching modes. If recovery requires keys, open **Restore keys** and explicitly choose how to continue.

Open **Private rooms** at `/rooms` to create a room or follow `/rooms/join#invite=…` to join explicitly. Waiting, live play and terminal replay share `/games/:gameId`. The room controller synchronizes each WebSocket connection without acquiring an AI lease or reading credentials. A lost move acknowledgement freezes new commands until an accepted revision resolves it or the user explicitly retries the identical command. [Room reconnection](../architecture/rooms.md#browser-room-reconnection) uses bounded backoff followed by a user retry. Resignation and owner closure always require a fresh confirmation. Departure, pagehide and identity loss retire sockets, requests and private state.

Terminal AI and room entry opens at the final ply with **Moves** selected. Later tab choices survive data refresh, replay navigation and completion of an already open game. The shared inspector remembers wide and stacked choices separately. These reads require private game access and no provider credentials. Follow the shared [replay presentation contract](../design-system.md#keyboard-and-chess-interaction) for synchronized details, archive recovery and PGN/next-game action priority; Sandbox retains its existing controls and independent game limit. For an [AI rematch](../product.md#ai-rematch), load each seat's models again and resolve any flagged changes before Start.

### Private history

Open `/history` to view your account's completed and aborted games. Guests see sign-in guidance. Older/Newer paginate through 20 summaries at a time. Re-entry returns to the newest page. Open replay to inspect a game without provider credentials.

History rows offer **Delete game**, and **Clear history** covers terminal games on every page. Separate dialogs explain the scope, initially focus Cancel, and block duplicate submissions. Success clears old list data, resets to the newest page, announces the result and focuses the list heading. Unconfirmed requests retain their dialog and offer explicit retry or Cancel/refresh. A failed refresh after confirmed deletion never restores old rows or claims the games are still saved. See the [deletion API](http-api.md#private-game-history) and [shared retention rules](../product.md#shared-room-retention).

## Sandbox UI

For implementation details, see the [Sandbox loaders and controller](../architecture/browser.md#sandbox-web-client).

Set `SANDBOX_ENABLED=true` in the local `.env`, apply migrations, and run `npm run dev`. Open `http://localhost:5173`, choose **Sandbox** in the header, then **Start sandbox**, or open `http://localhost:5173/sandbox` directly. Arena at `/` provides the separate [AI-versus-AI flow](#arena-entry-data). Loading setup checks for an unfinished game without creating a guest. When disabled, Sandbox is absent from navigation and direct links show an unavailable page without mounting the game client. The Sandbox service indicator checks the database through `/ready`; API creation and access checks remain authoritative if web and API settings differ.

One guest controls White and Black. Select a source and a highlighted destination, or use the [board keyboard controls](../design-system.md#keyboard-and-chess-interaction). Promotion always requires an explicit piece choice. Flip board changes presentation only. Pieces, turn, result, and SAN history stay unchanged until an authoritative response arrives.

The entry screen shows a read-only standard-position preview. Its single **Start sandbox** action sits in the desktop rail and before the board on mobile; inspecting the preview never creates a guest session or submits moves. Sandbox has its own [unfinished-game limit](../product.md#development-sandbox): starting or recovering it does not select or modify an unfinished Arena game, and an unfinished Sandbox does not block Arena setup.

An uncertain submission keeps the original move or lifecycle command in memory. **Check game status** reads the authorized snapshot; **Retry same move** or **Retry same command** reuses the original ID, version, and payload. A same-version GET is still uncertain because the first request could commit later. Rejections also require synchronization before another command. Access loss clears the private position, replay, and export text, returns to the standard-position preview, and requires **Start sandbox again**.

Creation updates the private URL to `/sandbox/games/<uuid>`. Refresh, reopening that URL, or opening `/sandbox` with an existing guest discovers the game without bootstrapping a new guest. Visiting Arena leaves the game unchanged; returning to Sandbox uses paused recovery. Recovery pauses an active game through a versioned command before enabling controls; an already-paused game requires no write. Choose **Resume** explicitly to continue. Concurrent active snapshots are reconciled with at most three pause attempts before **Retry recovery** is offered. An uncertain pause follows the same command retry flow as a move.

**Pause** and **Resume** preserve the position and history. **Abort**, **Resign White**, and **Resign Black** are available while active or paused. The confirmation dialog initially focuses Cancel and explains the outcome. Abortion displays **Game stopped**, keeps result `*`, and releases the unfinished-game slot. Resignation awards the other color the win, including when the resigning color is off-turn.

Completed and aborted games show their result and termination reason, open replay at the final ply, and offer **First**, **Previous**, **Next**, **Last**, and selectable SAN moves. Replay changes only the displayed position. **Copy PGN** and **Download PGN** fetch the private, authorized export endpoint; clipboard failure reveals selectable text. A download contains the canonical UTF-8 text in `neurochess-<uuid>.pgn`. **New game** preserves the previous record and private URL; browser Back can reopen it. Access remains limited to the owning guest until the [configured inactivity expiry](../development.md#environment-contract). This development flow exposes no recent-games list and performs no retention cleanup.

Visible copy and document metadata come from `apps/web/src/i18n/en.ts`. Use complete messages and named placeholders; keep UCI, SAN, and coordinates unchanged. The i18next resource declaration type-checks keys, falls back to English, and ships no browser-language detection. Inter and Orbitron are bundled locally. API error codes map to catalog entries; do not display server messages or caught exceptions.

Presentation uses Tailwind CSS utilities in JSX. The [design-system tokens](../design-system.md#foundations), base layer, and the few custom utilities live in `apps/web/src/styles.css`; shared controls sit under `apps/web/src/ui`. Prettier sorts class names, so run `npm run format` after editing markup. Tests select elements by role, accessible name, or data attribute rather than by class.

## Account UI

Use `/auth/sign-up`, `/auth/sign-in`, `/auth/verify`, `/auth/forgot-password` and `/auth/reset-password` for the email lifecycle, or the Google/GitHub buttons on the entry forms. Configure [SMTP](../development.md#email-delivery) or [OAuth clients](../development.md#oauth-clients) for the desired methods. An unavailable method offers a safe error and another sign-in path. Registration and verification require a subsequent explicit sign-in. Request acknowledgements describe receipt, never guaranteed email delivery. The password reset form removes its token fragment immediately and requires a fresh sign-in after completion.

Every method reaches username onboarding before account gameplay. `/account` edits the private profile, renames the username, removes an imported avatar, and offers sign-out and [account deletion](http-api.md#account-deletion). Shared onboarding returns to the allowlisted destination. Deletion remains available before onboarding and preserves the recent-sign-in and uncertain-acknowledgement rules. Provider image failures use initials; uploads and arbitrary URLs remain unavailable. When signed in, setup, game controls and recovery in the public modes use account authority without guest bootstrap. Guest games remain separate, and Sandbox remains guest-only. [Provider keys](#credential-ui) opens account credential settings; [History](#private-history) opens private results and terminal game deletion.

Identity changes, expiry and reset invalidation clear page keys and private state. A previously authenticated page that loses its session requires sign-in or explicit guest continuation. Follow the [identity policy](../architecture/identity-and-credentials.md#authentication-and-guest-sessions) and [mode-specific recovery rules](../product.md#recovery-by-mode). See [account acceptance](testing.md#account-lifecycle-acceptance) for fixture setup and verification.

## Credential UI

Open **Provider keys** at `/account/credentials` to save a labeled key, inspect masked metadata, revoke one key or clear all saved keys. Management is available before username onboarding. The **Save this key to my account** checkbox starts unchecked. Read the persistence notice and explicitly check the box to enable saving. Submitted raw values clear even when acknowledgement fails. Reconcile [uncertain saves](http-api.md#saved-credential-api) before offering an explicit retry. Revoke/clear dialogs initially focus Cancel and explain [what happens to in-flight requests](../product.md#saved-credential-use-and-revocation). Leaving an AI match for settings ends its controller. Returning requires [paused recovery](../product.md#recovery-by-mode).

Setup and paused recovery default each AI seat to **Use for this tab**. Accounts can explicitly select a saved key from the matching provider. Changing source or provider discards obsolete discovery results and model selections. Metadata refresh never selects a key. See [credential ownership and invalidation](../architecture/identity-and-credentials.md#credential-lifecycle), the [recovery dialog](../design-system.md#credential-and-telemetry-rules) and [browser acceptance](testing.md#account-lifecycle-acceptance).

## Browser analysis service

`apps/web/src/analysis` owns the reusable browser service described by the
[Stockfish contract](../architecture/analysis.md#stockfish-worker). Create one `AnalysisScheduler`
per authorized game view with its identity/game lifetime and complete canonical
history. `show(ply)` selects the foreground position; `updateHistory` accepts only
extensions of that history. `seed` accepts bounded, verified-prefix samples in page
memory and preserves older profiles until replacement. Subscribe to per-ply states;
analysis never calls game commands or provider clients.

Prefix validation uses the domain's read-only `replayPositions` iterator and yields
between batches of at most eight plies or after eight milliseconds of elapsed batch
work (an individual rules-engine step is indivisible). Seed batches share one replay
pass, and lifetime cancellation interrupts validation before any new worker starts.

Bind it with `bindAnalysisLifetime`, supplying the view's abort signal and an access
reauthorization callback. Abort that signal on navigation, identity/access loss, or
acknowledged deletion, and call the returned cleanup on unmount. Visibility return
must complete reauthorization before computation resumes. Use `retry(ply)` only for
an explicit analysis Retry; it is independent of provider recovery. Feature adapters
own authorized history and access refresh; the service does not discover games or
grant access.

`gameplay/analysis-binding.ts` connects accepted match, room and Sandbox snapshots
to the scheduler through a separate `GameAnalysisController`. It owns cancellable
sample reads, uploads, retained responses and explicit saving retries under the
[private persistence policy](../architecture/analysis.md#private-persistence-and-replacement).
Feature adapters supply read-only access refresh and the replay selection.
Shared arena components receive data and callbacks. Engine Retry and saving Retry
never issue game commands.

Run `npm run test:e2e -- test/e2e/evaluation.spec.ts` for the five-project browser
acceptance of all public modes, private saved replay, independent room samples,
worker failure and unsaved-result recovery. Provider fixtures assert that their
chess context contains no analysis, opponent commentary or identities.

Vite verifies and emits the [current lite single-threaded engine](../architecture/analysis.md#engine-and-analysis-profile) under `<base>/engines/<profileId>/`. Its `index.html` links the manifest, exact source archive, embedded network, notices and rebuild instructions from `apps/web/vendor/stockfish`. Ordinary application entry does not fetch the engine. Builds consume the verified package files directly.
The source rebuild separately pins Emscripten and Terser through the manifest and
`build-package-lock.json`. Keep corresponding source materials with every distributed version.
Follow the [rollback gate](../operations.md#application-rollback-compatibility)
before changing the active engine to an earlier profile.
The application license and compatibility policy are selected in
[ADR-0021](../decisions/0021-project-license-and-source-distribution.md). Web builds
also package the application build sources and GPL text using `tar` on PATH;
the [licensing policy](../licensing.md) covers rebuilds and public source/notice checks.

Run `npm run test:unit -- apps/web/src/analysis apps/web/stockfish-assets.test.ts`
for protocol, scheduler, lifetime and distribution checks. Run
`npm run test:e2e -- test/e2e/analysis.spec.ts --workers=1` for the real engine in an
isolated production build, including a non-root asset base, JS/WASM failures,
explicit Retry, and verified no-move checkmate. A static policy page hosts the
test-only entry on a temporary origin. The performance suite opens an authorized
private game directly at its canonical path on the API-allowed origin and verifies
the board position. Production application routes use the domain root.
WASM load rejection may surface only through
the bounded initialization timeout in the upstream loader.

### Responsive layouts and performance budgets

Run `npm run test:e2e -- test/e2e/responsive-analysis.spec.ts --workers=1` for entry,
live analysis, credential recovery, replay/Events, history, account and credential
settings, and room invitation/replay layouts. The desktop and touch projects together
cover 320, 390, 768, 1024 and 1440 CSS px, long model/credential/participant labels,
expanded translations and 200% root text. The short-viewport check verifies focused
fields and actions remain reachable; it does not emulate an operating-system keyboard.

`npm run build` uses `apps/web/build.ts` to set production mode before Vite resolves
the shared API environment. This keeps development React out of production web
artifacts even when the API's `NODE_ENV` is `development` or `test`.

Run `npm run test:performance` separately from integration and other browser suites:
they share the disposable database and ports. It builds a temporary production web
artifact through the same build entry, serves
it with Vite preview solely as a test harness, and uses the real application/API,
injected provider transports and packaged Stockfish. It does not exercise production
hosting or call paid providers. CI runs each viewport project in its own performance
job with one Playwright worker, independently of the browser shards, and retains only
allowlisted numeric measurements and asset names.

Budgets for this repeatable Chromium lab profile:

| Measurement                                                           | Budget                                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Initial requested JS + CSS, sum of individual gzip sizes              | 300 KiB (1 MiB uncompressed)                                                                   |
| Engine JS + WASM pair, uncompressed                                   | 2 MiB; zero engine requests on entry/account routes                                            |
| Worker creation through first `readyok`, cold localhost fetch         | 2 seconds                                                                                      |
| Exported WASM linear-memory allocation after initial/live analysis    | 160 MiB                                                                                        |
| Worker JavaScript used heap                                           | 16 MiB                                                                                         |
| Sampled worker CPU active fraction during live/200-ply replay windows | 90% of one worker thread                                                                       |
| Human move through UI and local API acknowledgement                   | 1 second                                                                                       |
| Board DOM commit through two animation frames                         | 100 ms                                                                                         |
| Open 200-ply private replay / select a position through two frames    | 2 seconds / 200 ms                                                                             |
| Worker lifetime and scheduling                                        | Check [profile limits](../architecture/analysis.md#engine-and-analysis-profile) and suspension |

The initial reference host is Windows 11, Intel Core Ultra 5 225F (10 logical CPUs),
32 GiB RAM, Playwright 1.63.0 Chromium 153, with 1440×1080 desktop and 390×844 Pixel 7
touch emulation, no CPU/network throttle, and localhost transport. Each run records
its actual browser, host and viewport alongside timings. Size budgets are deterministic;
timing/CPU limits include headroom for the CI runner and are regression gates, not
field-performance or physical-device guarantees. Investigate changed artifacts,
environment and repeated measurements before changing a budget.

Reports are printed to the command output and written under the configured Playwright
performance output directory (by default the OS temporary directory). Gzip sizes are
computed comparisons. Preview can negotiate compression with the browser. Resource Timing
records the WASM transfer separately. A separate memory-only test wraps WASM
instantiation to read exported memory sizes, because the CDP JavaScript heap excludes
WASM linear memory. Timing and CPU runs use untouched engine assets. These memory
figures exclude browser/native overhead and do not replace the profile's verified
[compiled maximum](../architecture/analysis.md#engine-and-analysis-profile). CPU sampling reduces the profile to numeric active/elapsed
time; raw stacks, UCI, private game content, cookies and keys are not retained.

Delayed and rejected JS/WASM loads must leave moves, terminal replay and explicit
analysis Retry usable. Repeated in-app mount/dispose and injected visibility events
must terminate workers and resume missing work through access revalidation, without
accumulating workers or queues. Headless visibility events exercise the application
handler; actual OS backgrounding, low-memory phones, browser zoom, safe-area hardware
and on-screen keyboards remain manual release checks. See the [current validation
limits](../design-system.md#validation-limits).

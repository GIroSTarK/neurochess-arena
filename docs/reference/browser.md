# Browser integration reference

Use this reference for browser URLs, navigation, hosting and performance checks. The [browser architecture](../architecture/browser.md) defines module and state ownership. See [Phase 6](../roadmap.md#phase-6--frontend-redesign) for build and screen availability.

## Browser routes

The public game path is `/games/<uuid>` for both AI modes and human rooms. The [HTTP reference](http-api.md#shared-game-routes) writes a parameter as `:gameId` and the [TanStack route tree](../architecture/browser.md#route-tree-and-reads) uses `$gameId`. Optional Sandbox paths are `/sandbox` and `/sandbox/games/<uuid>`.

- Match path segments case-sensitively. Accept either UUID case and one trailing slash without redirect. Use lowercase UUIDs for requests and generated links, and omit the trailing slash when generating links.
- Missing or malformed IDs, encoded separators, extra segments, `game` queries on entry routes and mixed path/query game targets show **Page unavailable** without requests or redirects.
- Ordinary links push history. Arena creation replaces `/`. Both AI replay setup actions replace the terminal path with `/`. Only [Set up a rematch](../product.md#ai-rematch) carries a draft. Sandbox creation pushes its game path, while discovery replaces `/sandbox`. Skip links keep the form. Back to a different visit of the same URL starts a fresh visit.
- Auth completion replaces its entry. Allow returns only to `/`, `/history`, `/rooms`, `/rooms/join` or a validated `/games/<uuid>`, without query, fragment, extra segment or trailing slash. Fall back to `/`. Never include invitations or Sandbox in auth returns.

Follow [browser startup and navigation](../architecture/browser.md#browser-routing) before creating the router. Keep handoffs in page memory. Never put secrets, invitations, private records or auth return targets in history state or scroll storage.

Static hosting must return the web HTML for these document paths while preserving assets and the separate API origin. Do not proxy all `/games/*` or `/sandbox/*` web requests to the API. Verify the selected host's fallback at deployment. The [application rollback checks](../operations.md#application-rollback-compatibility) also require canonical paths.

For [smoke testing](testing.md#web-and-release-checks), use a build that includes the web app. Stop development and preview servers. `npm run smoke` starts the built API and Vite preview using the [local API environment and migrated database](testing.md#fresh-install-and-migration-acceptance). It checks that canonical Arena/Sandbox game paths, account/auth/History and unknown paths return the same SPA HTML without redirects. Emitted scripts/styles retain their asset types and missing assets requested with a non-HTML Accept header return 404. Overlapping private paths on the API origin must still return JSON authorization/not-found responses even with an HTML Accept header.

Vite preview's generic fallback also returns HTML for missing asset URLs when Accept permits HTML or `*/*`. The [production Caddy artifact and rehearsal](../operations.md#probes-and-acceptance) exclude static asset paths from fallback regardless of Accept and verify document routes, MIME/cache behavior and the separate JSON API origin. `npm run smoke` remains the local preview check; it does not establish live-host deployment behavior.

### Static legal pages

Build `/privacy.html` and `/terms.html` as separate Vite HTML entries from `apps/web/src/i18n/legal-en.ts` with the shared theme. Serve them outside the router, without JavaScript, an account or the API. Expose homepage links without JavaScript. Footer links open in a separate tab to preserve the current game. Keep the copy aligned with deployed data practices, operator contact details and providers.

### Extending routes

For each addition to the [route tree](../architecture/browser.md#route-tree-and-reads) check the following.

1. Supply page metadata and shared URL builders. Use `Link` or router navigation for local app destinations. Keep literal build gates for development features.
2. Preload code only. Verify that link hover and focus make no API requests. On navigation, validate the target and check access before any private read.
3. Neither preload nor a loader creates a guest or sends a gameplay command. Test [activation after navigation](../architecture/browser.md#2-reload-during-play) separately.
4. A repeat read cannot repeat recovery, replace a newer snapshot or reset keys.
5. Test the production route tree in memory, then cover links, history and focus in Playwright. Keep test-only routes out of the production tree and module graph.

### Public identity and authentication data

Every private page resolves identity before its first private read. Account and saved-key management allow an incomplete profile. Gameplay and History require completed onboarding, which returns to the allowlisted destination. Unknown, invalid, disabled and Sandbox routes never start public identity observation.

Account writes carry the displayed account and validate their input before the request. After an intentional identity change, continue with the new identity instead of adopting results from the old one.

Follow the [identity lifetime rules](../architecture/browser.md#identity-lifetimes) and [secret input rules](../architecture/browser.md#state-ownership). Reset forms on identity change and `pagehide`. Leave for OAuth only through the validated provider URL.

### Arena entry data

| Destination                | Entry behavior                                                                                                                                                                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` and `/rooms`           | Offer a return to any [unfinished public game](../product.md#game-modes) without bootstrapping a guest. AI setup and unfinished AI play can read masked account key metadata.                                                                                                |
| AI setup → `/games/<uuid>` | The [Start handoff](../architecture/browser.md#start-handoff) keeps credentials and control. Follow the [AI setup](../interaction.md#ai-setup) and [live control](../interaction.md#game-screens) rules for each mode.                                                       |
| `/rooms/join#invite=…`     | Follow [invitation entry](../product.md#invitations-and-entry). Only explicit Join admits the player. Waiting, play and replay share the public game path.                                                                                                                   |
| Unfinished game            | The authorized server mode selects [recovery](../product.md#recovery-by-mode). Offer an explicit link for a mismatch with enabled Sandbox. Rooms use [socket synchronization](../architecture/browser.md#7-socket-lost-just-after-a-human-move) without an AI lease or keys. |
| Terminal game              | Require private access. Open [replay](../interaction.md#replay) with **Moves** selected and no credentials. Preserve the chosen panel when an open game ends, on refresh of the data and during replay.                                                                      |

### Private history

Open `/history` to view your account's completed and aborted games. Guests see sign-in guidance. Older/Newer paginate through 20 summaries at a time. Re-entry returns to the newest page. Open replay to inspect a game without provider credentials.

History rows offer **Delete game**, and **Clear history** covers terminal games on every page. Separate dialogs explain the scope, initially focus Cancel, and block duplicate submissions. Success clears old list data, resets to the newest page, announces the result and focuses the list heading. Unconfirmed requests retain their dialog and offer explicit retry or Cancel/refresh. A failed refresh after confirmed deletion never restores old rows or claims the games are still saved. See the [deletion API](http-api.md#private-game-history) and [shared retention rules](../product.md#shared-room-retention).

## Sandbox UI

The [roadmap](../roadmap.md#phase-6--frontend-redesign) leaves open whether Sandbox gets a new screen or is retired. A new screen follows these rules. The [Sandbox client rules](../architecture/browser.md#sandbox-web-client) own its state and recovery, and the [interaction contract](../interaction.md) owns controls, feedback and wording.

With a [web build that includes the Sandbox module](../architecture/browser.md#sandbox-web-client), set `SANDBOX_ENABLED=true` in the local `.env`, apply migrations, run `npm run dev` and open `http://localhost:5173/sandbox`. When Sandbox is disabled, navigation omits it and direct links show an unavailable page without mounting the game client. Read service readiness from `/ready`. API creation and access checks remain authoritative if web and API settings differ.

- **Entry.** Show a read-only standard position with a single Start action. Opening the page checks for an unfinished game. It never creates a guest session or submits a move. Sandbox has its own [unfinished-game limit](../product.md#development-sandbox), so it neither changes nor blocks an Arena game.
- **Play.** One guest controls White and Black. Promotion always requires an explicit piece choice. Flipping the board changes presentation only. Pieces, turn, result and history stay unchanged until an authoritative response arrives.
- **Commands and recovery.** Follow the [Sandbox session rules](../architecture/browser.md#sandbox-web-client) and [uncertain-command rules](../architecture/browser.md#uncertain-commands). Keep the accepted board visible while a result is uncertain. On access loss clear the position, replay and export text, return to preview and require an explicit fresh Start.
- **Ending a game.** Pause and Resume preserve position and history. Abort and resignation work while active or paused and require confirmation. Abort keeps result `*` and releases the unfinished-game slot. Resignation awards the other color the win, even off-turn.
- **Finished games.** Show the result and termination reason and follow the shared [replay and export rules](../interaction.md#replay). A download contains the canonical UTF-8 text in `neurochess-<uuid>.pgn`. A new game preserves the previous record and private URL, and browser Back can reopen it. Access remains limited to the owning guest until the [configured inactivity expiry](../development.md#environment-contract). There is no recent-games list or retention cleanup.

## Account UI

For [email and OAuth entry](../architecture/browser.md#route-tree-and-reads), configure [SMTP](../development.md#email-delivery) or [OAuth](../development.md#oauth-clients). Offer an alternative if a method is unavailable. Acknowledge receipt without promising delivery. Require explicit sign-in after registration, verification or password reset.

`/account` supports username and avatar changes, sign-out and [account deletion](http-api.md#account-deletion). Keep deletion available before onboarding. Onboarding returns to the allowlisted destination. Follow the [identity transition policy](../product.md#identity-changes-and-account-linking) and [account acceptance tests](testing.md#account-lifecycle-acceptance).

## Credential UI

`/account/credentials` opens **Provider keys** before or after onboarding. Follow the [consent and display rules](../interaction.md#credential-and-telemetry-rules) and [management flow](../interaction.md#page-flows). Clear submitted plaintext even on a lost acknowledgement. Reconcile [uncertain saves](http-api.md#saved-credential-api) before explicit retry. Explain [in-flight revocation](../product.md#saved-credential-use-and-revocation) in the Cancel-first confirmation.

Changing source or provider invalidates obsolete model choices. Leaving a game for settings ends control. On return, follow [recovery by mode](../product.md#recovery-by-mode).

## Browser analysis service

Use the [analysis contract](../architecture/analysis.md) for verified prefixes, scheduling, visibility, identity changes and private persistence. Check [browser integration](../architecture/browser.md#6-telemetry-and-evaluation-during-piece-movement) with a growing history. Verifying a long history must keep the board responsive.

Verify analysis in all public modes and private replay, including independent samples
for each room participant and recovery after a worker or save failure. Check that
provider requests exclude analysis, opponent commentary and identities.

A release web build must verify and emit the [lite single-threaded JS/WASM pair](../architecture/analysis.md#engine-and-analysis-profile) under `<base>/engines/<profileId>/` from the package files. Link the manifest, exact source archive, embedded network, notices and [rebuild instructions](../../vendor/stockfish/REBUILD.md) from that directory's `index.html`. Check that ordinary entry does not fetch the engine.

The source rebuild pins Emscripten and Terser through the manifest and `build-package-lock.json`. Retain matching materials for every distributed version under the [licensing policy](../licensing.md#website-source-offer). Apply the [rollback gate](../operations.md#application-rollback-compatibility) before changing to an earlier profile.

Cover the protocol, scheduler, lifetimes and distribution files with unit tests. Test
the real engine in an isolated production build, including a non-root asset base,
JS/WASM failures, explicit Retry and verified no-move checkmate. Verify the board
position when opening an authorized private game at its canonical path on the
API-allowed origin. Production application routes use the domain root.
WASM load rejection may surface only through
the bounded initialization timeout in the upstream loader.

### Responsive layouts and performance budgets

Use the [screen acceptance checklist](../interaction.md#accessibility-and-acceptance) for widths, keyboard use and enlarged or translated text. Check focused fields and actions in short viewports, then verify on-screen keyboards in the [physical browser matrix](testing.md#physical-browser-release-matrix).

The web build uses `apps/web/build.ts` to set production mode before Vite resolves
the shared API environment. This keeps development React out of production web
artifacts even when the API's `NODE_ENV` is `development` or `test`.

Write new Playwright measurements under `test/performance/` for the production web
build. Run `npm run test:performance` separately from integration and E2E because
they share the disposable database and ports. The runner builds a temporary web
artifact and serves it with Vite preview. Use the real API, injected provider
transports and packaged Stockfish. CI runs each viewport project with one worker.
Retain only allowlisted numeric measurements and asset names.

Report the size of JavaScript and CSS requested on initial load of `/` without
enforcing a size limit. In `measurements.json`, use `entryBytes` for the uncompressed
total and `entryGzipBytes` for the sum of individually gzipped sizes.

Apply these budgets to the Chromium lab profile.

| Measurement                                                           | Budget                                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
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
its actual browser, host and viewport alongside timings. Size measurements are deterministic.
Timing and CPU limits include headroom for the CI runner. They detect regressions
in this lab profile. Performance on physical devices may vary. Investigate changed artifacts,
environment and repeated measurements before changing a budget.

Write reports to the configured Playwright output directory (by default in the OS
temporary directory). Gzip sizes are computed comparisons. Record WASM transfer
separately with Resource Timing. Measure exported WASM linear memory separately from
the CDP JavaScript heap. Keep engine assets unchanged for timing and CPU runs.
These figures exclude browser/native overhead and complement the profile's
[compiled maximum](../architecture/analysis.md#engine-and-analysis-profile).
Keep only numeric active and elapsed CPU times. Discard raw stacks, UCI, private
game content, cookies and keys.

Delayed and rejected JS/WASM loads must leave moves, terminal replay and explicit
analysis Retry usable. Repeated in-app mount/dispose and injected visibility events
must terminate workers and resume missing work through access revalidation, without
accumulating workers or queues. Headless visibility events exercise the application
handler; actual OS backgrounding, low-memory phones, browser zoom, safe-area hardware
and on-screen keyboards remain manual release checks. See the [current validation
limits](../interaction.md#validation-limits).

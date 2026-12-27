# Browser integration reference

Use this guide for URLs, history, hosting and performance. The [route tree](../architecture/browser.md#route-tree-and-reads) defines access checks and loaders. The [client guide](frontend-integration.md) covers API calls and retries. Check [Phase 6 availability](../roadmap.md#phase-6--frontend-redesign) before running web checks.

## Browser routes

Serve the app at the domain root. See [hosting and smoke checks](#hosting-and-build-checks) for fallback behavior. All public modes use `/games/<uuid>` for live play and private replay, including waiting rooms. The [HTTP reference](http-api.md#shared-game-routes) writes `:gameId` and the router writes `$gameId`.

- Match path segments case-sensitively. Accept either UUID case and one trailing slash without redirect. Generate links without a trailing slash and use lowercase UUIDs for links and requests.
- Show **Page unavailable** without requests or redirects for unknown or disabled routes, missing or malformed IDs, encoded separators or extra segments. Apply the same rule to a `game` query on `/`, `/sandbox`, `/games/<uuid>` or `/sandbox/games/<uuid>`, even if empty or repeated.
- Use shared URL builders and router links. Use native navigation for validated OAuth departure, fatal reload, fragment focus, static pages and downloads. Follow [startup validation](../architecture/browser.md#browser-routing) before matching any URL.

### Incoming URL fields

Check the original path and fields before [scrubbing the address](../architecture/browser.md#browser-routing), including on Back and Forward. An invalid route stays unavailable after cleanup. Never use a query parameter as a credential or return destination.

| Path                   | Accepted input                                                                      | After cleanup                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `/rooms/join`          | `#invite=…` matching [`roomInvitationSchema`](../../packages/contracts/src/room.ts) | Hold the code for [room entry](#arena-entry-data). Opening the link never joins.         |
| `/auth/reset-password` | `#token=…` matching the [reset token schema](../../packages/contracts/src/auth.ts)  | Hold the token for [explicit reset submission](../architecture/browser.md#private-data). |
| `/`                    | [Email verification outcome](http-api.md#emailpassword-api)                         | Show the result. On success offer **Sign in** at `/`.                                    |
| `/`                    | [OAuth outcome](http-api.md#google-and-github-oauth)                                | Confirm sign-in with a fresh session read or show the localized failure.                 |

Accept each field once, only in its listed location. For callback queries accept `auth` alone on success and require one matching `code` on error. Ignore unrelated query fields. Preserve ordinary [skip links](#arena-entry-data).

Scrub malformed, duplicate or misplaced secrets and callbacks before routing, including `?invite=` and `?token=`. Discard the entire invalid input without resolving a code, submitting a token or acting on a callback. On a valid route, offer an explicit way to reopen the invitation, request a new link or try sign-in again.

### Arena entry data

| Action                                                    | Browser history                             | What carries over                                                             |
| --------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------- |
| Ordinary link                                             | Push                                        | Begin a new [visit](../architecture/browser.md#game-entry)                    |
| Reload or return to a previous visit                      | Keep the target URL                         | Recheck access and [recover by mode](../product.md#recovery-by-mode)          |
| Confirmed AI Start at `/`                                 | Replace with `/games/<uuid>`                | [Current visit](../architecture/browser.md#start-handoff) and scroll position |
| Create or Join from `/rooms` or `/rooms/join`             | Push `/games/<uuid>`                        | [Room data](../architecture/browser.md#private-rooms) for the new visit       |
| **Set up a rematch** or **Start with different settings** | Replace the terminal path with `/`          | Only the first action carries a [draft](../product.md#ai-rematch)             |
| Confirmed Sandbox Start                                   | Push `/sandbox/games/<uuid>`                | Current visit and scroll position                                             |
| Unfinished game discovered at `/sandbox`                  | Replace with `/sandbox/games/<uuid>`        | [Recover the game](../architecture/browser.md#sandbox-web-client)             |
| Auth completion                                           | Replace the auth entry                      | Only the [destination for that outcome](#account-ui)                          |
| Skip link on the same path and query                      | Native fragment, including Back and Forward | Same form, session, keys and control. No entry reads or recovery Pause        |

Open an [invitation](../product.md#invitations-and-entry) at `/rooms/join#invite=…`. The [manual entry field](../interaction.md#invitation-entry) accepts the code alone. Only explicit Join admits a player.

Check the private URL against [authorized game details](http-api.md#shared-game-routes) before recovery or replay. A snapshot alone has no `configuration`. A [matching Start handoff](../architecture/browser.md#start-handoff) skips the entry read.

All three public modes share `/games/<uuid>`. A mode mismatch occurs only when that URL identifies a Sandbox game (`configuration: null`) or an enabled `/sandbox/games/<uuid>` URL identifies a public game (non-null configuration). Explain the mismatch and offer a link only if the destination branch is enabled. Never switch automatically.

### Account UI

After registration acknowledgement, open `/auth/verify`. After a successful password reset, open `/auth/sign-in`. [Email verification](#incoming-url-fields) returns to `/`. All three flows require [separate sign-in](../product.md#emailpassword-lifecycle).

Only internal navigation may supply a return target for sign-in. Keep it in [page memory](../architecture/browser.md#private-data). Allow only `/`, `/history`, `/rooms`, `/rooms/join` or a valid `/games/<uuid>`. Reject queries, fragments, extra segments and trailing slashes. Fall back to `/`. OAuth always returns to `/`. Explain [guest separation](../product.md#identity-changes-and-account-linking) and invitation loss before departure.

Use shared username onboarding and return to the validated destination. An auth result alone issues no game command. Only a subsequent [committed, authorized game entry](../architecture/browser.md#game-entry) triggers [recovery by mode](../product.md#recovery-by-mode), including Pause for unfinished AI games.

Keep `/account` available before onboarding, including profile edits, sign-out and [account deletion](http-api.md#account-deletion). Signing in again for deletion follows the same return rules. Use the [explicit Account link](../interaction.md#authentication-and-profile) to get back to `/account`.

See [auth screens](../interaction.md#authentication-and-profile) for acknowledgements and alternatives when [email](../development.md#email-delivery) or [OAuth](../development.md#oauth-clients) is unavailable. Follow [account entry](frontend-integration.md#account-and-guest-entry) and [acceptance](testing.md#account-lifecycle-acceptance).

### Credential UI

`/account/credentials` opens **Provider keys** before or after onboarding. Leaving play for settings ends control. Follow [consent and management](../interaction.md#saved-keys) and [save recovery](frontend-integration.md#saved-credentials) rules. Explain [in-flight revocation](../product.md#saved-credential-use-and-revocation) with Cancel focused first.

### Private history

Start each visit to `/history` on the newest page with no cursor. Request 20 [terminal games](../interaction.md#history-and-deletion) per page. Keep the stack of page cursors only for this visit.

- **Older** requests the [next page](frontend-integration.md#replay-history-and-analysis) with the returned `nextCursor` unchanged. Disable it when the cursor is null.
- **Newer** uses the previous request cursor, omitting it for the newest page. Disable it when there is no previous page.
- On success, push the new cursor for Older or pop the current one for Newer, then focus the list heading. A failed page change leaves the stack intact.

**Delete game** targets one result. **Clear history** spans all pages. Use separate [confirmations](../product.md#private-history-and-deletion) and explain [shared retention](../product.md#shared-room-retention).

On acknowledgement, reset the stack, [evict old data and reload the newest page](../architecture/browser.md#identity-lifetimes), announce the outcome and focus the list heading. A failed refresh must never restore stale rows or suggest the games are still saved.

If the outcome is uncertain, keep the dialog open and refresh under the same account before offering [another write](frontend-integration.md#other-operations). Allow **Cancel** to dismiss and refresh. If the read fails, offer to retry the read. Never infer success from a refresh.

- Offer an explicit **Delete game** retry only for the same UUID while the game is still accessible. Absence from one page is inconclusive. If the row is missing, check [game details](http-api.md#shared-game-routes) by ID. On a private 404, say the game is no longer available and withdraw the retry.
- **Clear history** always requires a fresh confirmation of the current scope. Warn that another clear can include games finished since the previous request.

### Sandbox UI

If the [optional Sandbox screen](../product.md#development-sandbox) ships, enable `SANDBOX_ENABLED=true` in the local `.env`, migrate, run `npm run dev` and open `http://localhost:5173/sandbox`. Disabled builds omit its navigation item. The [Sandbox API](http-api.md#sandbox-api) still enforces access independently.

Label the screen **Sandbox** and reuse the shared game components. Show a read-only starting board and one Start action. Show `/ready` separately from game access. Follow [Sandbox controls](../interaction.md#development-sandbox) and [session recovery](../architecture/browser.md#sandbox-web-client).

New game leaves the old private URL reachable with Back until guest expiry. Use the [shared replay and PGN download rules](../interaction.md#replay). Sandbox has no recent-games list or retention cleanup.

## Hosting and build checks

`apps/web/build.ts` selects production mode before Vite reads the shared API environment. This keeps development React out of production builds even with a development or test `NODE_ENV`.

Preserve these interfaces when restoring the web build or update their consumers and checks together.

- [Docker](../../deploy/Dockerfile) imports `parseWebEnvironment` from `apps/web/src/app/env.ts` directly in Node before `npm run build`. It passes `process.env` and requires HTTPS for the returned [`VITE_API_BASE_URL`](../development.md#environment-contract).
- The [isolated browser server](../../test/browser/server/main.ts) calls `buildWeb(config)` from [`apps/web/build.ts`](../../apps/web/build.ts). Honor Vite overrides including `build.outDir` for the temporary production preview.
- [Smoke](../../scripts/smoke.mjs) looks for the literal `<div id="root"></div>` in the built HTML. Keep [no-JavaScript links](#static-legal-pages) outside it. Include double-quoted `src` or `href` references under `/assets/` ending in `.js` and `.css`, without queries or fragments.

Serve the same SPA HTML for [document paths](#browser-routes) and unknown routes without redirects. Preserve asset types and the separate API origin. Never proxy game document paths to the API. Overlapping private API paths return JSON authorization or not-found responses even for HTML requests.

- **Local preview.** Stop development and preview servers. With a web build and [migrated local database](testing.md#fresh-install-and-migration-acceptance), [`npm run smoke`](testing.md#web-and-release-checks) starts the API and Vite preview. Check Arena, Sandbox, account, auth, History, unknown paths and assets. Missing assets return 404 for non-HTML requests. Preview can return HTML when Accept permits HTML or `*/*`.
- **Production.** [Rehearse Caddy](../operations.md#probes-and-acceptance) with the deployed fallback, MIME and cache rules. Exclude static asset paths from fallback regardless of Accept. Check canonical URLs on [rollback](../operations.md#application-rollback-compatibility) too.

### Static legal pages

Build `/privacy.html` and `/terms.html` as separate Vite HTML entries from `apps/web/src/i18n/legal-en.ts` with the shared theme. Serve them outside the router without JavaScript, an account or the API. Link both from the homepage without JavaScript.

Follow the [legal page review](../licensing.md#legal-page-review) for copy and the [public release files](../licensing.md#public-release-files) checklist for footer links and downloads. Open footer links in a separate tab to preserve play.

### Browser analysis service

Ship the verified [lite single-threaded JS/WASM pair](../architecture/analysis.md#engine-and-analysis-profile) from the package under `<base>/engines/<profileId>/`. Its `index.html` links the manifest, exact source archive, embedded network, notices and [rebuild instructions](../../vendor/stockfish/REBUILD.md). The manifest and `build-package-lock.json` pin Emscripten and Terser. Retain [matching sources](../licensing.md#website-source-offer) for every distributed version and check [rollback compatibility](../operations.md#application-rollback-compatibility) before changing profiles.

- Unit-test the protocol, scheduler, lifetimes and distribution files. Check that ordinary entry never fetches the engine.
- Test the real engine in an isolated production build, including a non-root asset base, failed JS/WASM loads, explicit Retry and verified no-move checkmate. A WASM rejection may surface only through the initialization timeout.
- Check the board on direct private entry at the allowed origin. Verify [analysis](../architecture/analysis.md) across all modes and replay, independent room samples, growing histories, and worker and save recovery. Check that providers receive no evaluation, opponent commentary or opponent identity.

## Responsive layouts and performance budgets

Use the [screen checklist](../interaction.md#accessibility-and-acceptance) for widths and enlarged or translated text. Check focused fields in short viewports and on-screen keyboards on [physical devices](testing.md#physical-browser-release-matrix).

Run `npm run test:performance` separately from integration and E2E because they share ports and the disposable database. Playwright tests under `test/performance/` use a temporary production build with Vite preview, the real API, injected provider transports and packaged Stockfish. CI uses one worker per viewport project.

Apply these budgets to the Chromium lab profile.

| Measurement                                                           | Budget                                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Engine JS + WASM pair, uncompressed                                   | 2 MiB. Zero engine requests on entry or account routes                                         |
| Worker creation through first `readyok`, cold localhost fetch         | 2 seconds                                                                                      |
| Exported WASM linear-memory allocation after initial/live analysis    | 160 MiB                                                                                        |
| Worker JavaScript used heap                                           | 16 MiB                                                                                         |
| Sampled worker CPU active fraction during live/200-ply replay windows | 90% of one worker thread                                                                       |
| Human move through UI and local API acknowledgement                   | 1 second                                                                                       |
| Board DOM commit through two animation frames                         | 100 ms                                                                                         |
| Open 200-ply private replay / select a position through two frames    | 2 seconds / 200 ms                                                                             |
| Worker lifetime and scheduling                                        | Check [profile limits](../architecture/analysis.md#engine-and-analysis-profile) and suspension |

- **Reference measurement.** Windows 11, Intel Core Ultra 5 225F (10 logical CPUs), 32 GiB RAM, Playwright 1.63.0 and Chromium 153.
- **Current runs.** Use the [pinned browsers](testing.md#supported-browsers-and-version-policy). Measure 1440×1080 desktop and 390×844 Pixel 7 touch emulation on localhost without CPU or network throttling.
- **Regressions.** Size measurements are deterministic. Timing and CPU limits include CI headroom. Check artifacts and environment changes and repeat measurements before revising budgets.

Delayed or failed loads must leave play, replay and Retry usable. Check repeated mount, disposal and visibility changes for worker termination, access revalidation and bounded queues. See [validation limits](../interaction.md#validation-limits) for physical checks.

### Performance measurements

Run each [viewport project](../../playwright.performance.config.ts) once. Check every sample against its budget, including on reruns. A missing or over-budget sample fails the run. Do not average across actions, windows or projects.

Record the revision, engine profile, host OS and build, CPU model, logical cores, RAM, Playwright and Chromium versions, launch options, viewport, device scale, touch, cache and throttling settings separately in the release record.

Write the [four CI reports](testing.md#ci-workflows-and-evidence) below to the configured Playwright output directory (default OS temporary directory). Include only allowlisted numeric measurements and asset names. Keep engine assets unchanged. Discard raw stacks, UCI, private content, cookies and keys.

#### Live play and entry

Start each route with an empty cache. Count engine requests from navigation until the page's primary controls are usable. Check `/` and the [auth routes](../architecture/browser.md#route-tree-and-reads) signed out, then `/account` and `/account/credentials` signed in. For `/`, count each requested JS and CSS file once. Read the packaged engine pair directly from the same build.

Use the [room API](http-api.md#private-room-http-api) to create and join a game in separate contexts. The owner plays Black. Measure the guest playing White. From the standard position, sort the current legal UCI moves in ASCII order at each ply `p` (starting at 1). Choose zero-based index `p % legalMoves.length`. Require each move to be accepted and the game to remain active through ply 200 under the [automatic draw policy](../product.md#automatic-draw-policy).

1. Open the joined room with an empty cache. Time worker creation through its first `readyok`. Wait for [synchronization](frontend-integration.md#synchronize-the-room) and the initial evaluation.
2. Start the live CPU window immediately before White's first input. Play six plies without deliberate delays. Click or tap White's moves on the board and have Black reply through the API. Wait for each accepted position before the next move.
3. Time each White move from source activation until both the local API acknowledgement and the accepted board update arrive. Separately time each board position change from DOM commit through the second consecutive animation frame.

`measurements.json` records request counts by route, entry asset names and sizes, engine file sizes and total, WASM transfer bytes from Resource Timing, startup, move and board timings in ms, and live CPU and heap samples. Report initial JS and CSS without a size limit. Use `entryBytes` for the uncompressed total and `entryGzipBytes` for the sum of individually gzipped sizes.

#### Private replay

After the live window and ply 6 evaluation, leave the game view. Continue the same sequence through the API with each participant's own session. At 200 plies have the owner close the room. Open the private URL in a fresh document with the same guest session so analysis must backfill.

- Measure from navigation start until [replay](../interaction.md#replay) shows the final board and position controls are usable. Do not wait for analysis.
- Once backfill starts, begin the replay CPU window immediately before selecting ply 0. Then select plies 100, 200 and 50 in order without deliberate delays. Time each activation through the second consecutive animation frame after both board and evaluation marker show the target ply. Include gaps without waiting for a score.

`long-replay.json` records the ply count, opening time and each selection time in ms, plus replay CPU and heap samples.

#### Worker resources and lifetime

Use the [worker probes](../../test/performance/probes.ts) for both **5-second** CPU windows. Keep the view visible for each full window even if input finishes early. Divide the sum of non-idle CDP sample intervals by elapsed time for that worker. Record both times in ms and the ratio. Sample CDP used JS heap in bytes at both ends of each window.

- `wasm-memory.json` records exported [linear memory](../architecture/analysis.md#engine-and-analysis-profile) in bytes after the initial evaluation and after the ply 6 evaluation. Keep transfer, allocation and heap separate. They exclude native overhead.
- `lifetimes.json` covers two replay visits after CPU sampling. During backfill on each visit, hide the document for one second, restore it, wait for access revalidation and resumed analysis, then navigate away. Record total workers created, peak live workers, workers remaining at hide and departure, peak concurrent searches, peak pending descriptors, minimum idle interval in ms and searches started while hidden. Check [profile limits](../architecture/analysis.md#engine-and-analysis-profile) and [suspension and disposal](../architecture/analysis.md#scheduling-and-lifetime) throughout.

# Roadmap

**Phase 6 is in progress. The first public release is pending.** Phases 0–5 delivered the [three game modes](product.md#game-modes): watch two AI models compete, play against an AI, or invite another person to a private online game. Phase 6 gives them a new interface.

## Phase 0 — Repository foundation

- [x] Set up the web app, API, and shared TypeScript packages in a monorepo with npm workspaces.
- [x] Provide a local PostgreSQL environment, database migrations, and automated checks in CI.

## Phase 1 — Chess vertical slice

- [x] Build a responsive chessboard with a dark theme and English as the first supported language.
- [x] Start from the standard position and use the server’s chess engine to validate moves and determine results.
- [x] Save positions and move history in FEN and PGN. Support pause, resume, replay, and PGN export.

## Phase 2 — AI arena core

- [x] Discover models and supported settings from OpenAI, Anthropic, Google, and OpenRouter using session-only API keys.
- [x] Configure White and Black independently for AI versus AI. Pause, resume, advance one move, adjust speed, or stop the game.
- [x] Play against an AI as White or Black.
- [x] Validate each AI move, retry invalid responses up to twice, and record a technical loss on the third invalid response. Pause for manual retry on provider failures.
- [x] Show response times and token usage for each model.

## Phase 3 — Accounts, encrypted credentials, and history

- [x] Offer sign-in with email and password, Google, or GitHub. Support email verification and password reset.
- [x] Let players choose a unique username and keep or remove an [imported provider avatar](product.md#usernames-and-avatars), with initials as fallback.
- [x] Let users opt in to encrypted key storage and select or revoke saved keys.
- [x] Limit each account or guest session to one unfinished game across the three modes.
- [x] Reopen unfinished AI games in a paused state after a reload. Require users to re-enter session-only keys or select saved keys before continuing.
- [x] Provide private game history and results, with options to delete a game, clear history, or delete the account.

## Phase 4 — Private online human games

- [x] Let registered players create a private room, choose a color, and invite a guest or registered player by link or code.
- [x] Synchronize server-validated moves in real time and let players reconnect without a gameplay deadline.
- [x] Let the room owner abort the game and keep the result in registered participants’ private history.

## Phase 5 — Analysis, polish, and release hardening

- [x] Analyze every move with Stockfish and show the evaluation graph during play and replay.
- [x] Show AI commentary, attempts, response times, token usage, and estimated costs. Flag missing usage or pricing data.
- [x] Refine desktop and mobile play across browsers, including keyboard navigation, focus, contrast, and reduced motion.

## Phase 6 — Frontend redesign

Work on `frontend-redesign` in the order below. `master` keeps the previous interface until the release merge. Follow the [acceptance rules](#phase-6-acceptance) for each item.

**Branch availability**

- Until the foundation is complete, use the [API quick start](../README.md#quick-start). `npm run build` builds the packages and API. Vite can start, but there is no web entry point. Preview, smoke and distribution checks require the new web build.
- The previous E2E and performance scenarios have been removed. Both Playwright commands fail on empty suites. Add E2E cases with each screen and measure production builds against the [performance budgets](reference/browser.md#responsive-layouts-and-performance-budgets).

- [x] Choose the scope and the [technology stack](decisions/0022-frontend-rewrite.md).
- [x] Choose the look of [Quiet](design-system.md#quiet) from mockups of a live AI versus AI game, check it on AI setup and record the palette, sizes, motion and piece set.
- [x] Approve the [browser architecture](architecture/browser.md#authority-and-visits), including module boundaries, routes, state ownership and session lifetimes.
- [x] Remove the previous frontend, including its Stockfish packaging, license pages and legal pages outside `src/`, with the tests and dependencies that served only it.
- [ ] Build the [foundation](#phase-6-acceptance) for the shell, shared components, tests and web distribution.
- [ ] AI versus AI from setup through live play and key recovery to replay, including analysis, telemetry and PGN.
- [ ] AI versus human with either color, including promotion and resignation.
- [ ] Accounts: registration, sign-in, email verification, password reset, onboarding, profile and account deletion.
- [ ] Saved provider keys.
- [ ] Private rooms: creation, invitation, joining, live play, reconnection and replay.
- [ ] Private history with deletion.
- [ ] Finish error, unavailable, legal and license pages. Verify [public links and downloads](licensing.md#release-procedure) against the packaged artifacts.
- [ ] Build a new development Sandbox screen or decide to retire the screen. Keep the [Sandbox API and independent slot](product.md#development-sandbox) either way.
- [ ] Design and implement [production deployment](#production-deployment) for the completed app.
- [ ] Complete the full browser matrix, performance budgets and [release acceptance](reference/testing.md#release-acceptance), then merge into `master`.

### Phase 6 acceptance

Close an item when its documentation matches the code and the [contributor and screen checks](../apps/web/AGENTS.md#finishing-a-roadmap-item) pass for everything delivered so far. Record checks that require a later item as pending in the change summary or CI. Name the dependency and run those checks when it lands. A missing scenario or report is never a pass. [CI requirements](reference/testing.md#ci-workflows-and-evidence) and release criteria stay in force even when an intermediate branch build cannot pass every job.

**Foundation** requires all of the following.

- Install the [stack and commit hook](decisions/0022-frontend-rewrite.md#stack). Build the theme and shared components. Review their [Storybook states](design-system.md#storybook) and run their [component tests](architecture/browser.md#localization-and-tests) in Vitest Browser Mode.
- During foundation, run the [shell and router](architecture/browser.md#browser-routing) with session observation only on a valid `/` route. Keep the shared root free of API calls. Defer profile, unfinished game and saved key reads until the [screens that need them](architecture/browser.md#route-tree-and-reads) ship.
- Test direct entry, navigation, Back and localized startup errors end to end. Expect one initial `auth.session()` call on entry to `/` and [normal session checks](architecture/browser.md#identity-lifetimes) while there. For every other unfinished destination and every [invalid URL](reference/browser.md#browser-routes), stop observation and show **Page unavailable** with working navigation, no API calls and no redirects.
- Restore production web output to `npm run build`. Check that it packages the [source, license, notices and engine materials](licensing.md#website-source-offer). Pass [smoke](reference/browser.md#hosting-and-build-checks). The later pages item covers final copy and public verification of links and downloads.

**AI games.** Test AI versus AI and then AI versus human as a guest with tab keys. When Accounts is ready, repeat both flows while signed in. Repeat them with saved keys when Saved provider keys is ready. Include [key recovery](interaction.md#credential-and-telemetry-rules) in each pass.

#### Production deployment

- Choose hosting, packaging and the production build process for the completed app. Document the architecture and required secrets.
- Configure HTTPS, reverse proxying, WebSockets and [static hosting](reference/browser.md#hosting-and-build-checks). Verify [runtime limits and security](reference/runtime.md).
- Set up persistent PostgreSQL, forward migrations, monitoring, backups and recovery. Verify that a restore preserves [privacy and account changes](architecture/identity-and-credentials.md#reconciling-restored-data).
- Automate deployment checks in CI. Document and rehearse installation, updates, rollback and recovery in isolation before release.

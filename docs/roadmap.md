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
- [x] Let players choose a unique username and avatar.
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
- [x] Prepare production deployment, security controls, monitoring, backups, and recovery.

The 2026-10-26 deployment at `neurochess-arena.com` and `api.neurochess-arena.com` was a rehearsal. The [pre-release compatibility policy](development.md#pre-release-compatibility) applies.

## Phase 6 — Frontend redesign

Work on `frontend-redesign` in the order below. `master` keeps the previous interface until the release merge. Close a screen item after the [screen checks](../apps/web/AGENTS.md#finishing-a-roadmap-item) pass and its documentation matches the code.

**Branch availability**

- Until the foundation is complete, use the [API quick start](../README.md#quick-start). `npm run build` builds the packages and API. Vite can start, but there is no web entry point. Preview, smoke, distribution checks and both production images require the new web build.
- The previous E2E and performance scenarios have been removed. Both Playwright commands fail on empty suites. Add E2E cases with each screen and measure production builds against the [performance budgets](reference/browser.md#responsive-layouts-and-performance-budgets).

- [x] Choose the scope and the [technology stack](decisions/0023-frontend-rewrite.md).
- [x] Choose the look of [Quiet](design-system.md#quiet) from mockups of a live AI versus AI game, check it on AI setup and record the palette, sizes, motion and piece set.
- [x] Design and approve the [architecture](architecture/browser.md#what-the-architecture-step-decides) with the chosen screens in view: module boundaries, route tree, state ownership and session lifecycles.
- [x] Remove the previous frontend, including its Stockfish packaging, license pages and legal pages outside `src/`, with the tests and dependencies that served only it.
- [ ] Lay the foundation. Add the stack, Storybook, tests and commit hook. Build the theme, shared components, shell, identity observation and routing. Restore web output to `npm run build`, including [source, notices and engine packaging checks](operations.md#dependency-and-asset-review). Restore smoke and production image builds.
- [ ] AI versus AI from setup through live play and key recovery to replay, including analysis, telemetry and PGN.
- [ ] AI versus human with either color, including promotion and resignation.
- [ ] Accounts: registration, sign-in, email verification, password reset, onboarding, profile and account deletion.
- [ ] Saved provider keys.
- [ ] Private rooms: creation, invitation, joining, live play, reconnection and replay.
- [ ] Private history with deletion.
- [ ] Finish error, unavailable, legal and license pages. Verify [public links and downloads](licensing.md#release-procedure) against the packaged artifacts.
- [ ] Development Sandbox: a new screen or a decision to retire it.
- [ ] Release: the full browser matrix, performance budgets, [release acceptance](operations.md#mvp-release-acceptance) and the merge into `master`.

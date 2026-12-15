# MVP roadmap

**All six phases are complete.** The [three game modes](product.md#game-modes) let people watch two AI models compete, play against an AI, or invite another person to a private online game.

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

On 2026-10-26, the deployment owner confirmed [MVP release acceptance](operations.md#mvp-release-acceptance) for [neurochess-arena.com](https://neurochess-arena.com) and [api.neurochess-arena.com](https://api.neurochess-arena.com).

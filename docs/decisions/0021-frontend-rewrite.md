# ADR-0021: Frontend rewrite and technology stack

**Status:** Accepted  
**Date:** 2026-12-23

**Scope update (2026-12-24):** The previous frontend is no longer a reference for the new one. Implementation follows the documents and asks the owner about open questions instead of reading the old code or its tests, as the [frontend instructions](../../apps/web/AGENTS.md#where-the-work-stands) describe. The initial bundle budget mentioned below is gone too. Its size is [reported without a limit](../reference/browser.md#responsive-layouts-and-performance-budgets).

**Compatibility (2026-12-25).** The rewrite follows the [pre-release policy](../development.md#pre-release-compatibility).

**Maintenance update (2026-12-28).** The original plan to maintain the previous interface until release no longer applies. The rewrite scope and technology stack are unchanged.

**Security update (2026-12-29).** [ADR-0023](0023-content-security-policy.md) defines the production content security policies for the static frontend and Stockfish. The app now permits inline CSS alongside self-hosted stylesheets.

**Pre-commit update (2027-01-02).** The [pre-commit hook](../development.md#code-formatting) extends the TypeScript checks to staged JavaScript files (`.js`, `.mjs` and `.cjs`) so scripts and configuration files follow the same style. ESLint applies fixes with zero warnings allowed, then Prettier formats the files. Staged YAML files (`.yaml` and `.yml`) go through Prettier alone.

## Context

The backend, the typed client and the [integration guide](../reference/frontend-integration.md) are ready for a new interface. The owner wants a new visual design, called Quiet, and a frontend written from scratch. [Phase 6](../roadmap.md#phase-6--frontend-redesign) tracks the work.

The structure of the previous frontend follows the old layout. Its route loaders keep private results in router caches, and its accessible controls are written by hand. Nearly every public screen ships in one initial chunk. The build of commit `67b790a` requests about 267 KiB of gzip JavaScript and CSS against a 300 KiB budget.

The static web app targets a [content security policy](../architecture/browser.md#production-csp) that allows styles only from the web origin. A static host cannot issue a nonce per request.

## Decision

### Scope

Write all of `apps/web/src` again: screens, components, styles, routes, stores, identity observation, game and room control, and browser analysis. The Stockfish integration, the license and source pages and the legal pages outside `src/` are removed and written again too. Do not move modules from the previous frontend, including the ones without React. They stay readable at commit `67b790a`, and their tests list cases worth covering.

The public workspace packages and the agreed contracts stay shared. The [licensing policy](../licensing.md) still applies to whatever replaces the removed files.

Keep the frontend in `apps/web`.

Design the architecture as a separate step and approve it before implementation. The [browser architecture](../architecture/browser.md) holds its requirements and will hold the result.

### Stack

Keep npm workspaces, TypeScript, React and Vite. All game HTTP and WebSocket traffic goes through `@neurochess/client`.

| Area               | Choice                                                   | Use                                                                                                                   |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Routing            | TanStack Router                                          | Typed navigation, access checks and preparation of page data                                                          |
| Client state       | Zustand vanilla                                          | One store per game session, read through selectors. Local element state stays in React                                |
| Server data        | TanStack Query with TanStack Router                      | Profile, history, saved-key metadata and completed games                                                              |
| Game session       | TypeScript with Zustand                                  | Explicit typed transitions, with network and timer operations kept apart. No XState                                   |
| Structure          | Feature-based, with selected Feature-Sliced Design rules | Modules by feature, public module interfaces and checked dependency directions                                        |
| Styling            | Tailwind CSS v4 with Class Variance Authority            | One semantic theme in `apps/web/src/styles.css`, utilities in JSX, default palette disabled                           |
| UI components      | shadcn/ui on Base UI                                     | Primitives added one by one and adapted to the theme. Game components are written in the project                      |
| Forms              | TanStack Form with Zod                                   | Field state, dependent model parameters and input checks. Transport schemas come from the contracts                   |
| Motion             | Motion for React with CSS                                | `motion-safe:` in CSS. Programmatic motion follows the same system preference, including a change during a transition |
| Chessboard         | Own component on React and Motion                        | The accepted position, interaction and accessibility. The server engine decides legality and results                  |
| Charts             | Recharts with shadcn/ui Charts                           | Stockfish scores, the selected ply, mate marks and gaps                                                               |
| Icons              | Lucide                                                   | Interface actions. Chess pieces and the brand are drawn separately                                                    |
| Typography         | Manrope Variable                                         | One self-hosted family, with tabular figures for changing numbers                                                     |
| Localization       | i18next with react-i18next                               | English first, typed keys, a catalog per feature and formatting through `Intl`                                        |
| Testing            | Vitest, Vitest Browser Mode, Playwright and axe-core     | Logic in Node.js, components in a browser, full flows in Playwright Test, automated and manual accessibility checks   |
| Code quality       | ESLint and Prettier                                      | Shared monorepo rules, sorted imports and classes, module boundaries through dependency-cruiser                       |
| Component workshop | Storybook                                                | Isolated states, themes, accessibility and interactions, reused by Vitest Browser Mode                                |
| Git hooks          | Husky with lint-staged                                   | Fast checks of staged files before a commit                                                                           |

Fix exact versions in the manifests and the root lockfile when each dependency is added.

One root `pre-commit` hook runs lint-staged: ESLint with fixes and no warnings, then Prettier for staged TypeScript, and Prettier alone for CSS, JSON and Markdown. Generated files stay excluded. There is no `pre-push` hook or Commitlint. The hook does not replace the [verification baseline](../development.md#verification) or CI.

## Consequences

- TanStack Router replaces the router chosen in [ADR-0016](0016-data-router-and-canonical-game-paths.md). Its canonical paths, history behavior and lifetime boundaries stay in force.
- Leases, recovery, uncertain commands and room reconnection are written again. A mistake there can repeat a paid provider request or lose a move, so their tests carry the most weight.
- Several chosen libraries have defaults that conflict with the production policy or the product rules. The [list of defaults to change](../architecture/browser.md#library-defaults-to-change) names them.
- The stack adds libraries to a bundle that is close to its budget. Measure the build with each addition, split code by route and load charts only with the screens that show them.
- Component tests move from jsdom to a real browser, so the jobs that run them need installed browsers.
- Set `HUSKY=0` for `npm ci` in CI and in source builds without a Git directory to skip hook installation.
- Every bundled package needs an entry in the [third-party notices](../../THIRD_PARTY_NOTICES.md).

## Alternatives considered

The owner reviewed the technologies in detail before choosing them. This record keeps the result, not the comparison.

- **Restyle the existing screens.** Lowest risk, but it keeps a component structure built around the old layout.
- **Move the previous logic without React.** It keeps code that is already tested, but ties the new architecture to its module boundaries and stores.
- **Build `apps/web-next` beside the old app.** The path `apps/web` appears in more than 40 files of configuration, scripts and tests, which would need a duplicate and then a rename. Old code next to new code also invites copying.

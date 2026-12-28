# Frontend instructions

These rules add to the [repository instructions](../../AGENTS.md). Read them before changing anything under `apps/web`.

## Where the work stands

Check [Phase 6](../../docs/roadmap.md#phase-6--frontend-redesign) for web and test availability, delivery order and acceptance criteria. When asked to continue Phase 6 without a specific task, start with the first unchecked item.

The user has approved the [Quiet design system](../../docs/design-system.md#quiet) and the [browser architecture](../../docs/architecture/browser.md). Follow both during implementation. Prototypes stay outside `src/`.

Write all of `src/` (including non-React logic), the Stockfish integration, license and legal pages, and tests from scratch using the approved documents. Do not consult the previous frontend, its unit tests, E2E scenarios, browser performance tests or page helpers on any branch or in Git history. Do not carry over their structure, copy, selectors, layout measurements or test cases.

Keep the engine sources, notices and manifests in [`vendor/stockfish`](../../vendor/stockfish/REBUILD.md). The [server profiles](../../docs/architecture/analysis.md#engine-and-analysis-profile) and [web distribution requirements](../../docs/licensing.md#website-source-offer) depend on them. Follow the [engine packaging rules](../../docs/reference/browser.md#browser-analysis-service) when building the web app.

Ask the owner about unresolved product, privacy or architectural decisions that affect the task. Record the answer in the document that owns it. Choose implementation details within the approved constraints.

## What to read

Read only what the task needs. Check dated updates before applying an ADR. For [ADR-0022](../../docs/decisions/0022-frontend-rewrite.md), read the scope update and [consequences](../../docs/decisions/0022-frontend-rewrite.md#consequences) along with the stack.

| Question                                                   | Source                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| How does this screen or control behave?                    | [Interaction contract](../../docs/interaction.md)                         |
| How does it look?                                          | [Design system](../../docs/design-system.md)                              |
| Where does this code belong, and who owns the state?       | [Browser architecture](../../docs/architecture/browser.md)                |
| Which library do I use for this?                           | [ADR-0022](../../docs/decisions/0022-frontend-rewrite.md#stack)           |
| How do I call the API, recover or retry?                   | [Frontend integration](../../docs/reference/frontend-integration.md)      |
| Who may do this, and in which mode?                        | [Product specification](../../docs/product.md)                            |
| Which URL, page rule or performance budget applies?        | [Browser reference](../../docs/reference/browser.md)                      |
| May I add another library, and which defaults must change? | [Dependency limits](../../docs/architecture/browser.md#dependency-limits) |

## Rules

- Call the API only through `@neurochess/client`. Only `identity` imports `createClient`. Pass scoped operations to other modules. Never resend a gameplay command automatically.
- [Preloading](../../docs/architecture/browser.md#route-tree-and-reads) may fetch code only. Rendering, window focus, route loading and cache refetching never start a gameplay command.
- Keep provider keys, passwords, reset tokens and invitation codes in page memory. Exclude them from stores, query keys, mutation variables, router state, storage, DevTools and logs. The only web URL exceptions are the [invitation link](../../docs/product.md#invitations-and-entry) and [incoming password reset link](../../docs/reference/http-api.md#emailpassword-api). Scrub their fragments before router startup. Never forward them to another URL.
- Style with semantic theme roles. Add a missing color or size to the theme first.
- Route every visible string through the localization layer.
- Colocate unit tests and stories with their owners. Put shared web fixtures, test helpers and setup in `apps/web/test/`. Find elements by role and accessible name.

## Finishing a roadmap item

1. Check the screen at 1440px and 390px with the keyboard during development. Before marking it complete, apply the [full screen acceptance checklist](../../docs/interaction.md#accessibility-and-acceptance) under the [Phase 6 acceptance rules](../../docs/roadmap.md#phase-6-acceptance). The [physical browser matrix](../../docs/reference/testing.md#physical-browser-release-matrix) applies to release candidates.
2. Cover logic with unit tests and components with stories. For each screen, derive new Playwright scenarios in `test/e2e/` from the user goal, permissions, failure modes and recovery rules. Use the [isolated test server](../../docs/reference/testing.md#test-server-and-artifacts) for setup.
3. Update the document that owns any rule you changed.
4. Run the [verification baseline](../../docs/development.md#verification).
5. Check the item in the roadmap.

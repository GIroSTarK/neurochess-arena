# Documentation

The [roadmap](roadmap.md) tracks delivery, including [which builds and tests are available on the redesign branch](roadmap.md#phase-6--frontend-redesign). Specifications define the behavior to implement.

## Start with a task

| Task                                       | Reading path                                                                                                                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run the project locally                    | [Quick start](../README.md#quick-start) → [environment and contributor guide](development.md)                                                                                          |
| Understand the product                     | [Product specification](product.md) → [interaction contract](interaction.md) → [design system](design-system.md)                                                                       |
| Understand the system                      | [Architecture overview](architecture.md) → the relevant subsystem contract below                                                                                                       |
| Integrate a frontend                       | [Typed client and gameplay walkthrough](reference/frontend-integration.md) → [HTTP and WebSocket API](reference/http-api.md)                                                           |
| Integrate or change an endpoint            | [OpenAPI and usage](reference/http-api.md#private-openapi-document) → [schemas](../packages/contracts/src/index.ts) → [verification](reference/testing.md#openapi-verification)        |
| Add or change a model adapter              | [Provider reference](reference/providers.md) → [provider architecture](architecture/providers.md)                                                                                      |
| Configure local email or OAuth             | [Account services](development.md#local-account-services) → [auth endpoints](reference/http-api.md#account-session-foundation)                                                         |
| Change or upgrade the schema               | [Migration workflow](development.md#migrations) → [compatibility by migration](reference/migrations.md) → [upgrade tests](reference/testing.md#fresh-install-and-migration-acceptance) |
| Build or change a screen                   | [Frontend instructions](../apps/web/AGENTS.md) → [interaction contract](interaction.md) → [browser architecture](architecture/browser.md) → [design system](design-system.md)          |
| Check URLs, history or performance         | [Browser reference](reference/browser.md) → [browser acceptance](reference/testing.md#running-acceptance)                                                                              |
| Run tests or prepare release evidence      | [Testing guide](reference/testing.md) → [release acceptance](operations.md#mvp-release-acceptance)                                                                                     |
| Deploy or roll back a release              | [Production operations](operations.md)                                                                                                                                                 |
| Check production limits, CSP or metrics    | [Production reference](reference/production.md) → [alert response](operations.md#operational-monitoring)                                                                               |
| Restore data or replace a failed host      | [Backup and recovery](recovery.md)                                                                                                                                                     |
| Rotate the saved-credential encryption key | [Credential rotation](credential-rotation.md)                                                                                                                                          |
| Publish sources or distribute a build      | [Licensing policy](licensing.md) → [third-party notices](../THIRD_PARTY_NOTICES.md)                                                                                                    |
| Understand why a decision was made         | [ADR index](decisions/README.md)                                                                                                                                                       |

## Subsystem contracts

The [architecture overview](architecture.md) owns component boundaries, the data map, and cross-system authority. Detailed contracts live in:

- [Browser structure, routing and state](architecture/browser.md)
- [Games, commands, AI turns, and recovery](architecture/games.md)
- [Identity and credentials](architecture/identity-and-credentials.md)
- [Private rooms and realtime delivery](architecture/rooms.md)
- [Stockfish analysis](architecture/analysis.md)
- [Providers and telemetry](architecture/providers.md)

## Maintaining the documentation

Update the document that owns the rule, then link to it from other guides. Product behavior belongs in the product specification, interface behavior in the interaction contract and appearance in the design system. API payloads and usage belong in the reference; operational commands belong in the runbooks. Keep implementation progress in the roadmap and execution evidence in the change, CI, or private release record. Use Git history for routine edit dates. Keep explicit dates for decisions, external observations and milestone evidence.

Preserve accepted ADRs as historical decisions. A later decision can supersede or extend part of an earlier one; add a forward pointer so a reader can find the current contract. Routine dependency pins belong with their manifest and current reference, rather than in a rewritten historical decision.

Use relative Markdown links to repository files and heading anchors. When moving a section, update inbound links and keep the destination discoverable from this index. The normal verification workflow includes `npm run format:check` for formatting and `npm run docs:check` for the following checks.

- Local links and heading anchors, root npm scripts, API environment table coverage and ADR index status.
- Concrete test filenames and paths in current guides. Paths in prose and commands start at the repository root, including `./` paths. Paths starting with `../` and relative Markdown links resolve from the document's directory.
- Windows Playwright image and server versions against `package-lock.json`, and the current Stockfish package and profile against the engine manifest.
- Inline `GET`, `POST`, `PUT`, `PATCH` and `DELETE` method/path pairs in the API reference against literal and table-driven declarations in feature `routes.ts` files and the auth allowlist. The checker also validates references to probes and monitoring routes when present. Review the extractor when registration patterns change.
- WebSocket examples against shared schemas, requiring both a subscription and a server message, plus named AI requests and the consistency of UUIDs and revisions across alternative walkthrough branches.

These static checks do not contact external services or execute the documented game sequence. Review link destinations and behavior against the implementation and tests.

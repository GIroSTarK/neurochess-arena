# Documentation

Use the [roadmap](roadmap.md) to check delivery status, including [which web builds and tests are available](roadmap.md#phase-6--frontend-redesign) in this revision. The guides describe the intended behavior. The [decision records](decisions/README.md) explain why.

## Start with a task

- **Run locally.** [Quick start](../README.md#quick-start) · [Environment](development.md#environment-contract) · [Email and OAuth](development.md#local-account-services) · [Commands](development.md#root-commands)
- **Understand the product.** [Game rules and permissions](product.md) · [Interaction and accessibility](interaction.md) · [Quiet design system](design-system.md)
- **Build a screen.** [Frontend instructions](../apps/web/AGENTS.md) · [Browser architecture](architecture/browser.md) · [URLs, hosting and performance](reference/browser.md) · [Screen acceptance](interaction.md#accessibility-and-acceptance)
- **Integrate the client.** [Typed operations](reference/frontend-integration.md) · [Client recovery and retries](reference/frontend-integration.md#reconciliation-and-retries) · [HTTP and WebSocket API](reference/http-api.md)
- **Recover a game.** [AI re-entry](reference/frontend-integration.md#return-refresh-or-server-restart) · [Lost AI turn or Step](reference/frontend-integration.md#lost-ai-turn-response) · [Command retries](reference/frontend-integration.md#game-commands) · [Room synchronization](reference/frontend-integration.md#synchronize-the-room)
- **Change an endpoint.** [Shared schemas](../packages/contracts/src/index.ts) · [OpenAPI](reference/http-api.md#private-openapi-document) · [Compatibility](reference/http-api.md#compatibility-and-rollout) · [Verification](reference/testing.md#openapi-verification)
- **Add a provider.** [Implementation checklist](reference/providers.md#adding-a-provider) · [Adapter contract](architecture/providers.md#ai-provider-boundary) · [Adapter tests](reference/providers.md#adapter-verification) · [Pricing](reference/providers.md#ai-cost-estimates)
- **Change the schema.** [Migration workflow](development.md#migrations) · [Compatibility](reference/migrations.md) · [Upgrade tests](reference/testing.md#fresh-install-and-migration-acceptance)
- **Verify a change.** [Contributor checks](development.md#verification) · [Tests by task](reference/testing.md) · [Focused runs](reference/testing.md#local-iteration) · [Browser acceptance](reference/testing.md#running-acceptance)

## Subsystem contracts

The [architecture overview](architecture.md) maps components, data, authority and lock order.

- [Browser modules, state and lifetimes](architecture/browser.md)
- [Server commands, AI turns and controller recovery](architecture/games.md)
- [Identity, credentials and deletion](architecture/identity-and-credentials.md)
- [Private rooms and realtime delivery](architecture/rooms.md) · [Shared write order](architecture/rooms.md#shared-room-write-order)
- [Stockfish analysis](architecture/analysis.md)
- [Providers and telemetry](architecture/providers.md)

## Security and release

- [Runtime limits, CSP and API diagnostics](reference/runtime.md) · [Offline credential rotation](credential-rotation.md)
- [Required web artifacts](licensing.md#website-source-offer) · [Stockfish packaging](reference/browser.md#browser-analysis-service) · [Engine rebuild](../vendor/stockfish/REBUILD.md)
- [Release acceptance](reference/testing.md#release-acceptance) · [Licensing and distribution](licensing.md) · [Third-party notices](../THIRD_PARTY_NOTICES.md)

## Maintaining the documentation

Edit the guide that owns the rule and link to it elsewhere. Keep progress in the roadmap and verification evidence in the change, CI or private release record. Use Git history for routine edits. Date decisions, external observations and milestone evidence.

Preserve [accepted decisions](decisions/README.md#status-values). Keep current dependency pins in the manifests. Link new guides from this index or a guide it reaches. Use relative paths and update incoming links when moving a file or heading.

Run `npm run format:check` and `npm run docs:check`. See [what the checks cover](reference/testing.md#documentation-checks).

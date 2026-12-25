# Documentation

Start with the [roadmap](roadmap.md) for delivery status and [what runs on the redesign branch](roadmap.md#phase-6--frontend-redesign). The guides describe the intended behavior. The [decision records](decisions/README.md) explain why.

## Start with a task

- **Run locally.** [Quick start](../README.md#quick-start) · [Environment](development.md#environment-contract) · [Email and OAuth](development.md#local-account-services) · [Commands](development.md#root-commands)
- **Understand the product.** [Game rules and permissions](product.md) · [Interaction and accessibility](interaction.md) · [Quiet design system](design-system.md)
- **Build a screen.** [Frontend instructions](../apps/web/AGENTS.md) · [Browser architecture](architecture/browser.md) · [URLs, hosting and performance](reference/browser.md)
- **Integrate the client.** [Typed operations and recovery](reference/frontend-integration.md) · [HTTP and WebSocket API](reference/http-api.md)
- **Change an endpoint.** [OpenAPI](reference/http-api.md#private-openapi-document) · [Shared schemas](../packages/contracts/src/index.ts) · [Verification](reference/testing.md#openapi-verification)
- **Add a provider.** [Adapter requirements](architecture/providers.md) · [Provider details and pricing](reference/providers.md)
- **Change the schema.** [Migration workflow](development.md#migrations) · [Compatibility](reference/migrations.md) · [Upgrade tests](reference/testing.md#fresh-install-and-migration-acceptance)
- **Verify a change.** [Contributor checks](development.md#verification) · [Testing guide](reference/testing.md) · [Browser acceptance](reference/testing.md#running-acceptance)

## Subsystem contracts

The [architecture overview](architecture.md) maps components, data, authority and lock order.

- [Browser modules, state and lifetimes](architecture/browser.md)
- [Game commands, AI turns and recovery](architecture/games.md)
- [Identity, credentials and deletion](architecture/identity-and-credentials.md)
- [Private rooms and realtime delivery](architecture/rooms.md)
- [Stockfish analysis](architecture/analysis.md)
- [Providers and telemetry](architecture/providers.md)

## Release and operations

- [Release checklist](operations.md#release-checklist) · [Licensing and distribution](licensing.md) · [Third-party notices](../THIRD_PARTY_NOTICES.md)
- [Deployment and rollback](operations.md) · [Limits, CSP and metrics](reference/production.md) · [Alert response](operations.md#operational-monitoring)
- [Backup and recovery](recovery.md) · [Credential rotation](credential-rotation.md)

## Maintaining the documentation

Edit the guide that owns the rule and link to it elsewhere. Keep progress in the roadmap and verification evidence in the change, CI or private release record. Use Git history for routine edits. Date decisions, external observations and milestone evidence.

Preserve [accepted decisions](decisions/README.md#status-values). Keep current dependency pins in the manifests. Link new guides from this index or a guide it reaches. Use relative paths and update incoming links when moving a file or heading.

Run `npm run format:check` and `npm run docs:check`. See [what the checks cover](reference/testing.md#documentation-checks).

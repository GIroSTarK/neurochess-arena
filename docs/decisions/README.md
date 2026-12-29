# Architecture decision records

Use an ADR for a decision that spans subsystems or would be costly to reverse. For current behavior, see the [product](../product.md) and [architecture](../architecture.md). The [roadmap](../roadmap.md) tracks delivery.

## Index

| ADR                                                             | Status   | Decision                                                                                                                         |
| --------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [0001](0001-typescript-monorepo-and-data-stack.md)              | Accepted | TypeScript monorepo, npm workspaces, PostgreSQL, Drizzle and Better Auth                                                         |
| [0002](0002-deterministic-chess-authority.md)                   | Accepted | Deterministic chess authority                                                                                                    |
| [0003](0003-ai-provider-adapter-and-move-contract.md)           | Accepted | Provider adapters and the move contract                                                                                          |
| [0004](0004-bring-your-own-key-security.md)                     | Accepted | Session-only keys and opt-in storage                                                                                             |
| [0005](0005-zod-runtime-contracts.md)                           | Accepted | Zod 4 runtime contracts                                                                                                          |
| [0006](0006-guest-owned-game-commands.md)                       | Accepted | Guest identity and atomic game commands                                                                                          |
| [0007](0007-lifecycle-recovery-and-private-replay.md)           | Accepted | Receipts, retries by operation and private game replay. [0016](0016-data-router-and-canonical-game-paths.md) replaces query URLs |
| [0008](0008-tailwind-css-presentation.md)                       | Accepted | Tailwind utilities and semantic theme                                                                                            |
| [0009](0009-ai-turn-reservations.md)                            | Accepted | AI turn reservations. [0010](0010-ai-failure-policy-and-invocations.md) replaces the interim dispatch policy                     |
| [0010](0010-ai-failure-policy-and-invocations.md)               | Accepted | AI retry budgets and invocation outcomes                                                                                         |
| [0011](0011-ai-controller-presence-and-step.md)                 | Accepted | Controller leases and paused single steps                                                                                        |
| [0012](0012-server-derived-principals-and-account-lifecycle.md) | Accepted | Server-derived identities and separate account ownership                                                                         |
| [0013](0013-encrypted-provider-credentials.md)                  | Accepted | Encrypted provider credentials. See [0014](0014-saved-credential-dispatch-and-revocation.md) for dispatch and revocation         |
| [0014](0014-saved-credential-dispatch-and-revocation.md)        | Accepted | Saved credential dispatch and revocation                                                                                         |
| [0015](0015-atomic-account-deletion.md)                         | Accepted | Atomic account deletion. See [0017](0017-private-room-lifecycle-and-shared-retention.md) for shared games                        |
| [0016](0016-data-router-and-canonical-game-paths.md)            | Accepted | Canonical game paths and navigation lifetimes. [0021](0021-frontend-rewrite.md) replaces the router                              |
| [0017](0017-private-room-lifecycle-and-shared-retention.md)     | Accepted | Private rooms, invitations, shared retention and write order                                                                     |
| [0018](0018-browser-analysis-and-private-samples.md)            | Accepted | Browser Stockfish analysis and private samples. See [0019](0019-project-license-and-source-distribution.md) for distribution     |
| [0019](0019-project-license-and-source-distribution.md)         | Accepted | GPL-3.0-only and matching web sources                                                                                            |
| [0020](0020-restored-password-invalidation.md)                  | Accepted | Invalidate superseded passwords during recovery                                                                                  |
| [0021](0021-frontend-rewrite.md)                                | Accepted | Frontend rewrite with TanStack Router, Query and Form, Zustand and shadcn/ui                                                     |
| [0022](0022-saved-credential-generations.md)                    | Accepted | Bind saved credential selections to a record generation                                                                          |
| [0023](0023-content-security-policy.md)                         | Accepted | One content security policy for all frontend HTML and a separate policy for the Stockfish worker script                          |

## Status values

- **Proposed** decisions are under review.
- **Accepted** decisions guide implementation. Read the dated notes for later changes.
- **Superseded** decisions have been replaced in full.
- **Rejected** proposals were considered and declined.

Preserve the original text. Record a new decision in `NNNN-title.md` and add its number and status to the index. Link to it from affected records in a dated note. For a partial replacement, keep the earlier record accepted and say which parts still apply. Update status in both places.

## Template

```markdown
# ADR-NNNN: Decision title

**Status:** Proposed  
**Date:** YYYY-MM-DD

## Context

What forces or constraints require a decision?

## Decision

What will the project do?

## Consequences

What becomes easier, harder, or constrained?

## Alternatives considered

What credible options were not selected and why?
```

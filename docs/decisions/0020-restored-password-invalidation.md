# ADR-0020: Invalidate superseded passwords during isolated recovery

**Status:** Accepted

**Date:** 2026-12-13

## Context

A database restore can resurrect a password replaced after the snapshot. Session deletion and auth-secret rotation leave that password hash usable. The [email lifecycle](../product.md#emailpassword-lifecycle) permits reset only for an existing password method.

## Decision

Apply these safeguards when [reconciling restored data](../architecture/identity-and-credentials.md#reconciling-restored-data). Require an explicit list of affected surviving user IDs in every reconciliation. Clear each restored password hash in the same transaction that invalidates sessions and recovery tokens. Preserve the existing credential binding and verification state so the owner can request a fresh, single-use email reset. Do not issue a session or assign a password on the owner's behalf.

Reject missing or ambiguous password bindings. Keep recovery private if evidence is incomplete, a mailbox or authentication method has changed, or the restored binding cannot be reconciled. Resolve those cases from authoritative state before promotion. Never infer an identity from a matching email or add a password to an OAuth-only account.

## Consequences

Older reconciliation manifests and tools must be replaced together. Affected users must reset before signing in. Each supported release must demonstrate that a cleared hash prevents sign-in and a fresh reset still works. No new authentication endpoint, secret store or database migration is needed.

## Alternatives considered

Removing the credential row would also disable legitimate password recovery. Copying password hashes into an incident manifest would expose sensitive authentication material. A blanket reset would disrupt unaffected owners and would still leave changed identity bindings unresolved.

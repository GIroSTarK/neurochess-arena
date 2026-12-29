# ADR-0023: Bind saved credential selections to a record generation

**Status:** Accepted

**Date:** 2026-12-29

## Context

[ADR-0015](0015-saved-credential-dispatch-and-revocation.md) protects an operation once it resolves a saved key. Another session can revoke and reuse the same account-scoped ID between selection and that first lookup. The replacement could then receive a request or be removed by a delayed revocation.

## Decision

PostgreSQL assigns a fresh UUID to each saved record. Save and list return it as `credentialGeneration`. Require the selected ID and generation together for discovery, AI turns and individual revocation. Match both under the account lock. Preserve the provider check and the existing envelope checks at reservation and dispatch. A stale reference follows the [missing-record rules](../reference/http-api.md#saved-credential-api).

## Consequences

[Migration 0007](../reference/migrations.md#schema-order) assigns generations to existing rows. Re-encryption preserves them. The generation carries no authority and stays out of game data. Deploy the updated client and API together. Session-only keys and account-wide clearing keep their existing contracts.

## Alternatives considered

Polling leaves a gap between reading metadata and acting on it. Retaining revoked IDs would require tombstones and change the deletion policy. Creation times and masked labels can coincide across saves.

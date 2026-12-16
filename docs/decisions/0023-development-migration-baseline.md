# ADR-0023: Development migration baseline

**Status:** Accepted

**Date:** 2026-12-17

## Context

The pre-release journal recorded successive versions of ownership, room admission, AI configuration and billing. Upgrading from some intermediate schemas required a commit between adding a game mode and using it. Keeping that history would tie the migration runner to a development sequence that has no required user data.

## Decision

Replace the development journal once, before release. Generate the [baseline](../reference/migrations.md#schema-order) from the current Drizzle declarations in dependency order. Create complete types, constraints and indexes alongside their tables. Use the standard PostgreSQL migrator and keep all subsequent changes forward-only.

## Consequences

The new journal starts a separate compatibility history. Existing development databases and their backups require their original revision. Use a [fresh database](../reference/migrations.md#existing-local-development-volumes) for the new history. The ownership, slot and retention rules in [ADR-0012](0012-independent-sandbox-game-slot.md) and [ADR-0018](0018-private-room-lifecycle-and-shared-retention.md) continue to apply.

# Migration compatibility

## Supported starting points

Start with an empty database or a database whose applied migrations match a prefix of the [current journal](../../packages/database/drizzle/meta/_journal.json). This also applies to [restored backups](../recovery.md#restore-into-isolation). Compare the recorded release and the hashes in `drizzle.__drizzle_migrations` with the SHA-256 hashes of the corresponding SQL files. If an earlier version of `0002` or `0003` was applied, use a [fresh database](#existing-local-development-volumes) even when the application tables are empty. Drizzle skips already recorded migration timestamps.

The [development baseline reset](../decisions/0023-development-migration-baseline.md) replaced the earlier bootstrap history. Databases and backups from that history cannot be upgraded in place by this journal. Keep the matching checkout and database together if you need the old data. Never clear the journal to force a migration.

### Existing local development volumes

To keep an old local database intact, start the development PostgreSQL service and create a separate database with an unused name. With the default Compose role, run the following command once.

```text
docker compose exec -T postgres createdb -U neurochess neurochess_fresh
```

Change only the database name in your local `DATABASE_URL` to `neurochess_fresh`, then run `npm run db:migrate`. The API and CLI must target the same database. A new checkout with an empty database can follow [local setup](../development.md#local-setup) directly.

## Schema order

The [Drizzle migrator](../../packages/database/src/migrations.ts) applies pending SQL in journal order in one transaction. The initial migrations create each table with its constraints and indexes. Game modes and command kinds include the room values from the start.

| Migration                                                                                   | Scope                                                                                   |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Identities and profiles](../../packages/database/drizzle/0000_identities_and_profiles.sql) | Guest sessions, Better Auth, account uniqueness and profiles                            |
| [Provider credentials](../../packages/database/drizzle/0001_provider_credentials.sql)       | Encrypted credentials keyed by account and credential ID                                |
| [Games and moves](../../packages/database/drizzle/0002_games_and_moves.sql)                 | Required public game modes, Sandbox, ownership, seats, moves, receipts and slots        |
| [AI execution](../../packages/database/drizzle/0003_ai_execution.sql)                       | Controllers, reservations, turns and attempts with explicit pricing and cost provenance |
| [Private rooms](../../packages/database/drizzle/0004_private_rooms.sql)                     | Invitations, admission receipts, creation retries and per-account history access        |
| [Private analysis](../../packages/database/drizzle/0005_private_analysis.sql)               | Account-specific evaluation samples linked to games                                     |
| [Room operation index](../../packages/database/drizzle/0006_room_creation_game_index.sql)   | Partial index on non-null game IDs for clearing creation results on game deletion       |
| [Invocation timing](../../packages/database/drizzle/0007_require_invocation_timing.sql)     | Require elapsed time on each resolved invocation                                        |
| [Pause receipts](../../packages/database/drizzle/0008_require_pause_reason.sql)             | Require a reason on each pause command                                                  |

Migration `0007` rejects resolved attempts without elapsed time. Migration `0008` rejects pause commands without a recorded reason. Use a [fresh development database](#existing-local-development-volumes) for incompatible pre-release data. Never infer missing measurements from service duration.

## Forward changes

Follow the [schema workflow](../development.md#migrations) and append new migrations. Test upgrades from the affected [populated starting schemas](testing.md#postgresql-integration-tests) as well as [fresh and repeated installs](testing.md#fresh-install-and-migration-acceptance). A database may skip intermediate releases. Avoid relying on a commit between pending files, especially when using a new value of an existing PostgreSQL enum.

Keep writers stopped throughout the [rollout](../operations.md#artifacts-and-rollout). Verify [rollback compatibility](../operations.md#application-rollback-compatibility) separately before restarting an older binary.

# Migration compatibility

## Supported starting points

Start the first public installation with an empty database. Keep test deployment data separate. For development, subsequent upgrades and [restored backups](../recovery.md#restore-into-isolation), verify both the schema and the origin of the data before reusing a database.

- **Schema.** Applied migrations must match a prefix of the [current journal](../../packages/database/drizzle/meta/_journal.json). Compare the timestamps and hashes in `drizzle.__drizzle_migrations` with the journal and the SHA-256 hashes of the SQL files. Drizzle skips recorded timestamps even if the SQL changed.
- **Data.** Exclude databases from before the [migration reset](../decisions/0023-development-migration-baseline.md) and samples from before the [analysis profile reset](../architecture/analysis.md#engine-and-analysis-profile). Check the source build because a matching SQL journal alone cannot establish sample provenance.

If either check fails or the build is unknown, keep the original database isolated. For development, use a [fresh database](#existing-local-development-volumes). Never clear the journal to force a migration.

### Existing local development volumes

To keep an old local database intact, start the development PostgreSQL service and create a separate database with an unused name. With the default Compose role, run the following command once.

```text
docker compose exec -T postgres createdb -U neurochess neurochess_fresh
```

Change only the database name in your local `DATABASE_URL` to `neurochess_fresh`, then run `npm run db:migrate`. The API and CLI must target the same database. A new checkout with an empty database can follow [local setup](../development.md#local-setup) directly.

## Schema order

The [Drizzle migrator](../../packages/database/src/migrations.ts) applies pending SQL in journal order in one transaction. The initial migrations create each table with its constraints and indexes. Game modes and command kinds include the room values from the start.

| Migration                                                                                   | Scope                                                                                  |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Identities and profiles](../../packages/database/drizzle/0000_identities_and_profiles.sql) | Guest sessions, Better Auth, account uniqueness and profiles                           |
| [Provider credentials](../../packages/database/drizzle/0001_provider_credentials.sql)       | Encrypted credentials keyed by account and credential ID                               |
| [Games and moves](../../packages/database/drizzle/0002_games_and_moves.sql)                 | Modes, Sandbox, ownership, seats, moves, slots, receipts and required pause reasons    |
| [AI execution](../../packages/database/drizzle/0003_ai_execution.sql)                       | Controllers, reservations, turns and attempts with timing, pricing and cost provenance |
| [Private rooms](../../packages/database/drizzle/0004_private_rooms.sql)                     | Invitations, admission receipts, creation retries and per-account history access       |
| [Private analysis](../../packages/database/drizzle/0005_private_analysis.sql)               | Account-specific evaluation samples linked to games                                    |
| [Room operation index](../../packages/database/drizzle/0006_room_creation_game_index.sql)   | Partial index on non-null game IDs for clearing creation results on game deletion      |

## Forward changes

Follow the [schema workflow](../development.md#migrations) and append new migrations. Test upgrades from the affected [populated starting schemas](testing.md#postgresql-integration-tests) as well as [fresh and repeated installs](testing.md#fresh-install-and-migration-acceptance). A single run may apply several pending migrations. Avoid relying on a commit between pending files, especially when using a new value of an existing PostgreSQL enum.

Keep writers stopped throughout the [rollout](../operations.md#artifacts-and-rollout). Verify [rollback compatibility](../operations.md#application-rollback-compatibility) separately before restarting an older binary.

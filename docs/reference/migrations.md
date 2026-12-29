# Migration compatibility

## Supported starting points

Start the first public installation with an empty database. Before reusing any database, verify the schema and the origin of its data.

- **Schema.** Applied migrations must match a prefix of the [current journal](../../packages/database/drizzle/meta/_journal.json). Compare the timestamps and hashes in `drizzle.__drizzle_migrations` with the journal and the SHA-256 hashes of the SQL files. Drizzle skips recorded timestamps even if the SQL changed.
- **Data.** For saved analysis, verify the source build's [profile manifests](../architecture/analysis.md#engine-and-analysis-profile) against the server registry. Samples store only the profile ID, so the SQL journal alone cannot establish their provenance.

If either check fails or the build is unknown, keep the original database isolated. For development, use a [fresh database](#existing-local-development-volumes). Never clear the journal to force a migration.

### Existing local development volumes

To start fresh without disturbing local data, create a separate database with an unused name. With the development PostgreSQL service running and the default Compose role, run the following command once.

```text
docker compose exec -T postgres createdb -U neurochess neurochess_fresh
```

Change only the database name in your local `DATABASE_URL` to `neurochess_fresh`, then run `npm run db:migrate`. The API and CLI must target the same database. A new checkout with an empty database can follow [local setup](../development.md#local-setup) directly.

## Schema order

The [Drizzle migrator](../../packages/database/src/migrations.ts) applies pending SQL in journal order in one transaction. Group migrations by dependency and define each table with its constraints and indexes.

| Migration                                                                                   | Scope                                                                                  |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Identities and profiles](../../packages/database/drizzle/0000_identities_and_profiles.sql) | Guest sessions, Better Auth, account uniqueness and profiles                           |
| [Provider credentials](../../packages/database/drizzle/0001_provider_credentials.sql)       | Encrypted credentials keyed by account and credential ID                               |
| [Games and moves](../../packages/database/drizzle/0002_games_and_moves.sql)                 | Modes, ownership, seats, moves, slots, receipts and required pause reasons             |
| [AI execution](../../packages/database/drizzle/0003_ai_execution.sql)                       | Controllers, reservations, turns and attempts with timing, pricing and cost provenance |
| [Private rooms](../../packages/database/drizzle/0004_private_rooms.sql)                     | Invitations, admission receipts, creation retries and per-account history access       |
| [Private analysis](../../packages/database/drizzle/0005_private_analysis.sql)               | Account-specific evaluation samples linked to games                                    |
| [Room operation index](../../packages/database/drizzle/0006_room_creation_game_index.sql)   | Partial index on non-null game IDs for clearing creation results on game deletion      |
| [Credential generation](../../packages/database/drizzle/0007_credential_generation.sql)     | Assign a stable generation UUID to each existing and future saved credential           |

## Forward changes

Follow the [schema workflow](../development.md#migrations) and append new migrations. Test upgrades from the affected [populated starting schemas](testing.md#postgresql-integration-tests) as well as [fresh and repeated installs](testing.md#fresh-install-and-migration-acceptance). A single run may apply several pending migrations. Avoid relying on a commit between pending files, especially when using a new value of an existing PostgreSQL enum.

Stop writers before applying migrations. Before restarting an older API, verify that it supports the current schema and every stored analysis profile. Never reverse an applied migration.

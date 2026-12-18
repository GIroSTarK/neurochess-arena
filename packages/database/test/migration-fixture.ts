import type { SQL } from "drizzle-orm";
import { expect } from "vitest";

import { withEmptyDatabase } from "../../../test/empty-database.js";
import { type DatabaseConnection, runMigrations } from "../src/index.js";

export type MigrationTransaction = Parameters<
  Parameters<DatabaseConnection["db"]["transaction"]>[0]
>[0];

export async function expectConstraintViolation(
  tx: MigrationTransaction,
  statement: SQL,
  code = "23514",
) {
  await expect(tx.transaction((savepoint) => savepoint.execute(statement))).rejects.toMatchObject({
    cause: { code },
  });
}

export async function withMigratedDatabase(scenario: (tx: MigrationTransaction) => Promise<void>) {
  await withEmptyDatabase(async (connection) => {
    await runMigrations(connection);
    await connection.db.transaction(scenario);
  });
}

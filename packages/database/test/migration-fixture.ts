import { randomUUID } from "node:crypto";

import { type SQL, sql } from "drizzle-orm";
import { expect } from "vitest";

import { integrationDatabase, testDatabaseUrl } from "../../../test/database.js";
import { createDatabase, type DatabaseConnection, runMigrations } from "../src/index.js";

// The SQL addresses public explicitly. A separate database also isolates Drizzle's journal.
export async function withEmptyDatabase(
  scenario: (connection: DatabaseConnection) => Promise<void>,
) {
  const url = new URL(testDatabaseUrl());
  const name = `migration_${randomUUID().replaceAll("-", "")}_test`;
  url.pathname = "/" + name;
  const admin = integrationDatabase();
  try {
    await admin.db.execute(sql`create database ${sql.identifier(name)} template template0`);
    const connection = createDatabase(url.href);
    try {
      expect((await connection.db.execute(sql`select current_database() as name`)).rows).toEqual([
        { name },
      ]);
      await scenario(connection);
    } finally {
      await connection.close();
      await admin.db.execute(sql`drop database ${sql.identifier(name)}`);
    }
  } finally {
    await admin.close();
  }
}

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

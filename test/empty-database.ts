import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";

import { createDatabase, type DatabaseConnection } from "@neurochess/database";
import { sql } from "drizzle-orm";

import { integrationDatabase, testDatabaseUrl } from "./database.js";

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
      assert.deepEqual((await connection.db.execute(sql`select current_database() as name`)).rows, [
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

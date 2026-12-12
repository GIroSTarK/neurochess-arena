import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { integrationDatabase } from "../../../test/database.js";
import type { DatabaseConnection } from "../src/index.js";

import { snapshotTables, withMigrationSchema } from "./migration-fixture.js";

let database: DatabaseConnection;
beforeAll(() => {
  database = integrationDatabase();
});
afterAll(async () => {
  await database.close();
});

it("preserves empty tables, sorted duplicate rows and per-table omissions in a snapshot", async () => {
  await withMigrationSchema(database, async ({ tx }) => {
    await tx.execute(sql`create table items (name text, id integer)`);
    await tx.execute(sql`insert into items values ('c', 1), ('a', 2), ('a', 3)`);
    await tx.execute(sql`create table labels (name text, id integer)`);
    await tx.execute(sql`insert into labels values (null, 1)`);
    await tx.execute(sql`create table unused (name text)`);

    expect(await snapshotTables(tx, ["items", "labels", "unused"], { items: ["id"] })).toEqual({
      items: [{ value: { name: "a" } }, { value: { name: "a" } }, { value: { name: "c" } }],
      labels: [{ value: { name: null, id: 1 } }],
      unused: [],
    });
    expect(await snapshotTables(tx, [])).toEqual({});
  });
});

it.each(["success", "assertion failure", "SQL failure"] as const)(
  "cleans up the isolated migration schema after %s",
  async (outcome) => {
    let schemaName = "";
    const searchPath = (await database.db.execute(sql`show search_path`)).rows;
    const scenario = withMigrationSchema(database, async (fixture) => {
      schemaName = fixture.schemaName;
      await fixture.applyMigration("0001_guest_owned_games");
      expect((await fixture.tx.execute(sql`select current_schema() as name`)).rows).toEqual([
        { name: schemaName },
      ]);
      if (outcome === "assertion failure") expect("actual").toBe("expected");
      if (outcome === "SQL failure") await fixture.tx.execute(sql`select 1 / 0`);
    });
    if (outcome === "success") await scenario;
    else if (outcome === "SQL failure") {
      await expect(scenario).rejects.toMatchObject({ cause: { code: "22012" } });
    } else await expect(scenario).rejects.toThrow("expected");
    expect(schemaName).not.toBe("");
    expect(
      (
        await database.db.execute(
          sql`select nspname from pg_namespace where nspname = ${schemaName}`,
        )
      ).rows,
    ).toEqual([]);
    expect((await database.db.execute(sql`show search_path`)).rows).toEqual(searchPath);
  },
);

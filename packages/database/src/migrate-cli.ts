import { createDatabase } from "./client.js";
import { databaseUrlFromEnvironment } from "./database-url.js";
import { loadRootEnvironment } from "./local-env.js";
import { runMigrations } from "./migrations.js";

try {
  loadRootEnvironment();
  const connection = createDatabase(databaseUrlFromEnvironment(process.env));

  try {
    await runMigrations(connection);
    process.stdout.write("Database migrations are current.\n");
  } finally {
    await connection.close();
  }
} catch {
  process.stderr.write(
    "Database migration failed. Check configuration and database availability.\n",
  );
  process.exitCode = 1;
}

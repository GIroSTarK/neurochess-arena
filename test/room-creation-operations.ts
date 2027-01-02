import { type DatabaseConnection, roomCreationOperations } from "@neurochess/database";
import { eq } from "drizzle-orm";

export async function readRoomCreationOperation(database: DatabaseConnection, userId: string) {
  const [operation] = await database.db
    .select()
    .from(roomCreationOperations)
    .where(eq(roomCreationOperations.userId, userId));

  return operation;
}

export async function seedRoomCreationOperation(
  database: DatabaseConnection,
  operation: typeof roomCreationOperations.$inferInsert,
) {
  await database.db.insert(roomCreationOperations).values(operation);
}

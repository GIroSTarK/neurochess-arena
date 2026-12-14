import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

export function aiParametersPredicate(column: AnyPgColumn, owner: "participant" | "invocation") {
  // Drizzle Kit compares CHECK expressions verbatim. Preserve the two layouts in 0003 and 0005.
  const line = sql.raw(owner === "participant" ? "\n        " : "\n      ");
  const nested = sql`${line}  `;
  const otherwise = owner === "participant" ? nested : sql` `;
  return sql.join(
    [
      sql`jsonb_typeof(${column}) = 'object'`,
      sql`octet_length(${column}::text) <= 512`,
      sql`${column} - array['temperature', 'reasoningEffort', 'maxOutputTokens'] = '{}'::jsonb`,
      sql.join(
        [
          sql`(not (${column} ? 'temperature') or case`,
          sql`when jsonb_typeof(${column}->'temperature') = 'number'`,
          sql`then (${column}->>'temperature')::numeric between 0 and 9007199254740991${otherwise}else false end)`,
        ],
        nested,
      ),
      sql.join(
        [
          sql`(not (${column} ? 'reasoningEffort') or (`,
          sql`jsonb_typeof(${column}->'reasoningEffort') = 'string'`,
          sql`and length(${column}->>'reasoningEffort') between 1 and 64`,
          sql`and ${column}->>'reasoningEffort' ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]*$'))`,
        ],
        nested,
      ),
      sql.join(
        [
          sql`(not (${column} ? 'maxOutputTokens') or case`,
          sql`when jsonb_typeof(${column}->'maxOutputTokens') = 'number'`,
          sql`then (${column}->>'maxOutputTokens')::numeric between 1 and 9007199254740991`,
          sql`  and mod((${column}->>'maxOutputTokens')::numeric, 1) = 0${otherwise}else false end)`,
        ],
        nested,
      ),
    ],
    sql`${line}and `,
  );
}

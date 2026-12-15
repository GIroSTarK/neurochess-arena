import * as contracts from "@neurochess/contracts";
import { z } from "zod";

import baseline from "./api-v1.json" with { type: "json" };
import * as v1 from "./api-v1/index.js";

type SchemaName = keyof typeof baseline.properties;
const names = Object.keys(baseline.properties) as SchemaName[];

function schemaByName(source: Record<SchemaName, unknown>, name: SchemaName): z.ZodType {
  const schema = source[name];
  if (!(schema instanceof z.ZodType)) throw new Error(`Missing contract: ${name}`);
  return schema;
}

export const supportedSchemas = Object.fromEntries(
  names.map((name) => [name, schemaByName(contracts, name)]),
);

// Resolve by export name only. The old reader must never parse with the candidate schema.
export function previousReader(schema: z.ZodType): z.ZodType {
  const name = names.find((key) => supportedSchemas[key] === schema);
  if (!name) throw new Error("Missing v1 contract");
  return schemaByName(v1, name);
}

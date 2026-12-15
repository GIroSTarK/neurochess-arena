import * as contracts from "@neurochess/contracts";
import { z } from "zod";

import baseline from "./api-v1.json" with { type: "json" };

type SchemaName = keyof typeof baseline.properties;
const names = Object.keys(baseline.properties) as SchemaName[];
export const supportedSchemas = Object.fromEntries<z.ZodType>(
  names.map((name) => [name, contracts[name]]),
);

// Resolve by export name only. The old reader must never parse with the candidate schema.
const readers = z.fromJSONSchema(baseline as z.core.JSONSchema.JSONSchema);
export function previousReader(schema: z.ZodType): z.ZodType {
  const name = names.find((key) => supportedSchemas[key] === schema);
  if (!name || !(readers instanceof z.ZodObject)) throw new Error("Missing v1 contract");
  const reader: unknown = readers.shape[name];
  if (!(reader instanceof z.ZodType)) throw new Error("Missing v1 reader");
  return reader;
}

import * as contracts from "@neurochess/contracts";
import type { OpenAPIV3_1 as OpenAPI } from "openapi-types";
import { z } from "zod";

function contract(value: unknown) {
  if (!(value instanceof z.ZodType)) throw new Error("Expected a Zod route schema");

  return value;
}

function clean(schema: z.core.JSONSchema.BaseSchema) {
  // Embedded schemas share the OpenAPI document's base URI for component references.
  delete schema.$id;
  delete schema.$schema;

  return schema as OpenAPI.SchemaObject;
}

export function input(schema: unknown) {
  return clean(z.toJSONSchema(contract(schema), { io: "input" }));
}

export function responseSchemas() {
  const registry = z.registry<{ id: string }>();
  const uri = (id: string) => `#/components/schemas/${id}`;
  function reference(value: unknown, inlineName?: string): OpenAPI.ReferenceObject {
    const schema = contract(value);
    const previous = registry.get(schema);
    if (previous) return { $ref: uri(previous.id) };
    const name = Object.entries(contracts).find(([, item]) => item === schema)?.[0];
    const id = name?.replace(/Schema$/, "") ?? inlineName;
    if (!id) throw new Error("Unnamed response schema");
    registry.add(schema, { id });

    return { $ref: uri(id) };
  }

  function components() {
    const { schemas } = z.toJSONSchema(registry, { io: "output", uri });

    return Object.fromEntries(
      Object.entries(schemas).map(([name, schema]) => [name, clean(schema)]),
    );
  }

  return { reference, components };
}

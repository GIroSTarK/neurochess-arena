import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { openApiDocument } from "./document.js";

const document = await openApiDocument();
const output = JSON.stringify(document, null, 2) + "\n";
const digest = createHash("sha256").update(output).digest("hex") + "\n";
const baseline = new URL("./openapi.sha256", import.meta.url);
await mkdir("dist", { recursive: true });
await writeFile("dist/openapi.json", output);

if (process.argv.includes("--check")) {
  if ((await readFile(baseline, "utf8")) !== digest) {
    throw new Error(
      "OpenAPI changed. Review dist/openapi.json and run npm run api:spec -- --update to accept the new contract.",
    );
  }
} else if (process.argv.includes("--update")) {
  await writeFile(baseline, digest);
}

console.log("Validated dist/openapi.json");

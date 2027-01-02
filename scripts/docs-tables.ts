import type { AiProvider } from "@neurochess/contracts";

import { requestPolicies } from "../apps/api/src/limits/policy.js";
import { priceCatalogue } from "../apps/api/src/pricing/catalogue.js";

function cells(line: string) {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function tableErrors<T>(
  file: string,
  lines: string[],
  label: string,
  headers: string[],
  expected: Map<string, T>,
  matches: (entry: T, row: string[]) => boolean,
): string[] {
  const start = lines.findIndex(
    (line) => line.startsWith("|") && cells(line).join("|") === headers.join("|"),
  );

  if (start < 0 || !/^\|[\s:|-]+\|$/.test(lines[start + 1] ?? "")) {
    return [`${file}: missing or invalid ${label} table`];
  }

  const errors: string[] = [];

  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i];
    if (!line?.startsWith("|")) break;
    const row = cells(line);
    const key = row[0] ?? "";
    const entry = expected.get(key);

    if (!entry) {
      errors.push(`${file}:${i + 1}: unknown or duplicate ${label} row`);
    } else if (row.length !== headers.length || !matches(entry, row)) {
      errors.push(`${file}:${i + 1}: ${label} mismatch for ${key}`);
    }

    expected.delete(key);
  }

  for (const key of expected.keys()) errors.push(`${file}: missing ${label} row for ${key}`);

  return errors;
}

export function budgetReferenceErrors(lines: string[]) {
  // These routes never charge a verified identity. Handshakes use separate connection caps.
  const anonymous = new Set(["bootstrap", "auth", "invitation", "fallback"]);

  return tableErrors(
    "docs/reference/runtime.md",
    lines,
    "request budget",
    [
      "Policy",
      "Traffic",
      "Per IP/minute",
      "Per verified identity/minute",
      "In-flight requests per API",
    ],
    new Map(
      Object.entries(requestPolicies).map(([name, budget]) => [`\`${name}\``, { name, ...budget }]),
    ),
    ({ name, ip, principal, inFlight }, [, traffic, perIp, perIdentity, concurrent]) =>
      Boolean(traffic) &&
      perIp === String(ip) &&
      perIdentity === (anonymous.has(name) ? "—" : String(principal)) &&
      concurrent === (inFlight === 0 ? "See connection caps below" : String(inFlight)),
  );
}

function decimalRate(value: string) {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

export function pricingReferenceErrors(lines: string[]) {
  const file = "docs/reference/providers.md";
  const names = {
    openai: "OpenAI",
    anthropic: "Anthropic",
    google: "Google",
    openrouter: "OpenRouter",
  } satisfies Record<AiProvider, string>;
  const errors = tableErrors(
    file,
    lines,
    "pricing",
    [
      "Provider and exact requested ID",
      "Required billable dimensions",
      "USD per million tokens",
      "Official price source",
    ],
    new Map(
      priceCatalogue.map((entry) => [`${names[entry.provider]} \`${entry.modelId}\``, entry]),
    ),
    ({ provider, rates, source }, [, dimensions, prices, link]) => {
      const columns: [string, string | undefined][] = [
        ["ordinary input", rates.inputTokens],
        [provider === "anthropic" ? "cache read" : "cached input", rates.cachedInputTokens],
        ["5-minute write", rates.cacheWrite5mTokens],
        ["1-hour write", rates.cacheWrite1hTokens],
        [provider === "google" ? "candidates" : "inclusive output", rates.outputTokens],
        ["thoughts", rates.reasoningTokens],
      ];
      const billed = columns.filter(([, rate]) => rate !== undefined);
      const values = prices?.split("/").map((value) => value.trim()) ?? [];

      return (
        dimensions === billed.map(([label]) => label).join(" / ") &&
        values.length === billed.length &&
        values.every(
          (value, i) =>
            /^\d+(?:\.\d+)?$/.test(value) &&
            decimalRate(value) === decimalRate(billed[i]?.[1] ?? ""),
        ) &&
        /^\[[^\]]+\]\(([^)]+)\)$/.exec(link ?? "")?.[1] === source
      );
    },
  );
  const version = /Version `([^`]+)`[^\n]*?\b(\d{4}-\d{2}-\d{2})\b/.exec(lines.join("\n"));

  if (
    !version ||
    priceCatalogue.some((entry) => entry.version !== version[1] || entry.checkedAt !== version[2])
  ) {
    errors.push(`${file}: pricing version or observation date differs from the catalogue`);
  }

  return errors;
}

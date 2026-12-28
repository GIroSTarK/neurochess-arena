const webSource = "(^|/)apps/web/src/";
const webBrowserModules = { path: webSource, pathNot: "\\.test\\.[^/]+$" };
const webProductionModules = {
  path: webBrowserModules.path,
  pathNot: "\\.(test|stories)\\.[^/]+$",
};
const firstPartyTestModules =
  "(^|/)((apps/[^/]+|packages/[^/]+)/(test/|src/test/)|test/|test-fixtures/)|\\.test\\.[^/]+$";

// docs/architecture/browser.md#module-map. A lazy edge can carry types at compile time.
const webModules = {
  app: {
    imports: ["identity", "ui", "i18n"],
    lazy: ["account", "credentials", "history", "game", "ai", "rooms"],
  },
  identity: { imports: [] },
  account: { imports: ["identity", "ui", "i18n"] },
  credentials: { imports: ["identity", "ui", "i18n"] },
  history: { imports: ["identity", "ui", "i18n"] },
  ai: { imports: ["identity", "credentials", "game", "ui", "i18n"] },
  rooms: { imports: ["identity", "game", "ui", "i18n"] },
  game: { imports: ["board", "ui", "i18n"], lazy: ["analysis"] },
  board: { imports: ["ui", "i18n"] },
  analysis: { imports: ["ui", "i18n"] },
  ui: { imports: ["i18n"] },
  i18n: { imports: [] },
  sandbox: { imports: ["game", "ui", "i18n"] },
};
const ownerPath = webSource + "(" + Object.keys(webModules).join("|") + ")/";
const entryPath = webSource + "main\\.tsx$";
const descriptorPath = webSource + "sandbox/routes\\.ts$";
const chessEntry = "(^|/)packages/chess/src/index\\.ts$";

function lazyRule(owner, from, targets) {
  return {
    name: "web-" + owner + "-lazy",
    severity: "error",
    from,
    to: {
      path: targets,
      dynamic: false,
      dependencyTypesNot: ["type-only"],
    },
  };
}

function moduleRules([owner, { imports, lazy = [] }]) {
  const from = { path: webSource + owner + "/" };
  const entry = (target) => webSource + target + "/index\\.ts$";
  return [
    {
      name: "web-" + owner + "-imports",
      severity: "error",
      from,
      to: { path: webSource, pathNot: [from.path, ...imports.map(entry), ...lazy.map(entry)] },
    },
    ...(lazy.length ? [lazyRule(owner, from, lazy.map(entry))] : []),
  ];
}

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    ...Object.entries(webModules).flatMap(moduleRules),
    // Module-level checks also catch files without any outgoing dependencies.
    ...[false, true].map((orphan) => ({
      name: orphan ? "web-known-module-orphan" : "web-known-module",
      severity: "error",
      from: { path: webSource + "[^/]+/", pathNot: ownerPath, orphan },
      to: {},
    })),
    {
      name: "web-resolved-imports",
      severity: "error",
      from: { path: webSource },
      to: { couldNotResolve: true },
    },
    {
      name: "web-entry-imports",
      severity: "error",
      from: { path: entryPath },
      to: {
        path: webSource,
        pathNot: [webSource + "(configure-zod\\.ts|styles\\.css|app/index\\.ts)$", descriptorPath],
      },
    },
    {
      name: "web-configure-zod-imports",
      severity: "error",
      from: { path: webSource + "configure-zod\\.ts$" },
      to: { pathNot: "(^|/)node_modules/zod/" },
    },
    {
      name: "web-external-public-entrypoints",
      severity: "error",
      from: { pathNot: [ownerPath, entryPath] },
      to: {
        path: webSource + "[^/]+/",
        pathNot: webSource + "(?!app/|sandbox/)[^/]+/index\\.ts$",
      },
    },
    {
      name: "web-sandbox-descriptor-imports",
      severity: "error",
      from: { path: descriptorPath },
      to: { path: webSource, pathNot: webSource + "sandbox/index\\.ts$" },
    },
    lazyRule("sandbox", { path: descriptorPath }, webSource + "sandbox/index\\.ts$"),
    {
      name: "web-chess-only-analysis",
      severity: "error",
      from: { path: webSource, pathNot: webSource + "analysis/" },
      to: { path: chessEntry },
    },
    {
      name: "web-chess-via-workspace",
      severity: "error",
      from: { path: webSource },
      to: { path: chessEntry, dependencyTypesNot: ["aliased-workspace"] },
    },
    {
      name: "web-chess-no-dynamic",
      severity: "error",
      from: { path: webSource },
      to: { path: chessEntry, dynamic: true },
    },
    {
      name: "web-production-no-node-builtins",
      comment: "Browser production modules cannot depend on Node.js infrastructure.",
      severity: "error",
      from: webBrowserModules,
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "web-production-no-server-libraries",
      comment: "Server libraries belong behind the API boundary, never in browser production code.",
      severity: "error",
      from: webBrowserModules,
      to: {
        path: "(^|/)node_modules/(fastify|fastify-type-provider-zod|@fastify/[^/]+|pg|pg-[^/]+|postgres|drizzle-orm|drizzle-kit|better-auth|pino)(/|$)",
      },
    },
    {
      name: "web-production-no-test-helpers",
      comment: "Test modules may use server infrastructure but cannot enter the production graph.",
      severity: "error",
      from: webProductionModules,
      to: { path: [firstPartyTestModules, "(^|/)node_modules/(@vitest|vitest)/"] },
    },
    {
      name: "web-production-no-stories",
      severity: "error",
      from: webProductionModules,
      to: {
        path: [
          "\\.stories\\.tsx?$",
          "(^|/node_modules/|^node_modules/)(@storybook/|storybook(/|$))",
        ],
      },
    },
    {
      name: "web-client-via-workspace",
      comment:
        "Relative imports of the client entrypoint would bypass ESLint's named import check.",
      severity: "error",
      from: { path: "(^|/)apps/web/" },
      to: {
        path: "(^|/)packages/client/src/index\\.ts$",
        dependencyTypesNot: ["aliased-workspace"],
      },
    },
    {
      name: "web-client-dynamic-import-only-identity",
      comment: "ESLint checks named imports. A dynamic import exposes the entire client namespace.",
      severity: "error",
      from: { path: "(^|/)apps/web/", pathNot: "(^|/)apps/web/src/identity/" },
      to: { path: "(^|/)packages/client/src/index\\.ts$", dynamic: true },
    },
    {
      name: "web-no-client-transport",
      comment: "Presentation and browser analysis can use pure client helpers only.",
      severity: "error",
      from: { path: webSource + "(board|ui|i18n|analysis)/" },
      to: { path: "(^|/)packages/client/src/(?!presentation\\.ts$)" },
    },
    {
      name: "stockfish-only-as-worker-asset",
      comment:
        "Engine code is copied as a verified lazy worker asset, never imported into application code.",
      severity: "error",
      from: { path: "(^|/)(apps/.*/src|packages)/" },
      to: { path: "(^|/)node_modules/stockfish/" },
    },
    {
      name: "api-production-no-test-helpers",
      comment: "API production cannot depend on test infrastructure, including scripted providers.",
      severity: "error",
      from: { path: "(^|/)apps/api/src/", pathNot: "(^|/)apps/api/src/test/|\\.test\\.[^/]+$" },
      to: { path: firstPartyTestModules },
    },
    {
      name: "no-circular-dependencies",
      comment: "Workspace modules must form an acyclic dependency graph.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "web-no-server-infrastructure",
      comment:
        "The web app can use shared contracts and chess helpers, but not API or database code.",
      severity: "error",
      from: { path: "(^|/)apps/web/" },
      to: { path: "(^|/)(apps/api|packages/database)/" },
    },
    {
      name: "api-no-web",
      comment: "The API must not depend on web implementation code.",
      severity: "error",
      from: { path: "(^|/)apps/api/" },
      to: { path: "(^|/)apps/web/" },
    },
    {
      name: "shared-packages-no-apps",
      comment: "Shared packages cannot depend on application entrypoints.",
      severity: "error",
      from: { path: "(^|/)packages/" },
      to: { path: "(^|/)apps/" },
    },
    {
      name: "client-only-contracts",
      comment:
        "The client uses the wire contracts and Zod independently of applications and server code.",
      severity: "error",
      from: { path: "(^|/)packages/client/" },
      to: {
        path: "(^|/)(packages/(?!client/|contracts/)|apps/|scripts/|node_modules/(?!zod/|vitest/))",
      },
    },
    {
      name: "client-production-no-test-helpers",
      severity: "error",
      from: { path: "(^|/)packages/client/", pathNot: "(^|/)packages/client/test/|\\.test\\.ts$" },
      to: { path: `${firstPartyTestModules}|(^|/)node_modules/vitest(/|$)` },
    },
    {
      name: "client-presentation-no-transport",
      comment: "The presentation entrypoint and its helpers cannot import client operations.",
      severity: "error",
      from: { path: "(^|/)packages/client/src/(presentation|position|telemetry)\\.ts$" },
      to: { path: "(^|/)packages/client/src/(?!(position|telemetry)\\.ts$)" },
    },
    {
      name: "client-sandbox-entrypoint-restricted",
      comment: "Public modes and transport tests use the typed client directly.",
      severity: "error",
      from: { pathNot: webSource + "sandbox/adapter\\.ts$" },
      to: { path: "(^|/)packages/client/src/sandbox\\.ts$" },
    },
    {
      name: "client-public-entrypoints-only",
      severity: "error",
      from: { pathNot: "(^|/)packages/client/" },
      to: { path: "(^|/)packages/client/src/(?!(index|presentation|sandbox)\\.ts$)" },
    },
    {
      name: "contracts-remain-a-leaf",
      comment:
        "Transport contracts may use external schema libraries but no product implementation.",
      severity: "error",
      from: { path: "(^|/)packages/contracts/" },
      to: { path: "(^|/)(apps|packages/(?!contracts/))" },
    },
    {
      name: "chess-remains-a-leaf",
      comment:
        "The deterministic chess domain must remain independent from application infrastructure.",
      severity: "error",
      from: { path: "(^|/)packages/chess/" },
      to: { path: "(^|/)(apps|packages/(?!chess/))" },
    },
    {
      name: "chess-engine-is-encapsulated",
      comment: "Consumers must use the chess domain, never the underlying rules engine.",
      severity: "error",
      from: { pathNot: "(^|/)packages/chess/" },
      to: { path: "(^|/)node_modules/chess\\.js/" },
    },
    {
      name: "shared-leaves-no-infrastructure",
      comment: "The chess domain and transport schemas cannot import server infrastructure.",
      severity: "error",
      from: { path: "(^|/)packages/(chess|contracts)/" },
      to: {
        path: "(^|/)node_modules/(fastify|fastify-type-provider-zod|@fastify/[^/]+|pg|pg-[^/]+|postgres|drizzle-orm|drizzle-kit|better-auth|pino)(/|$)",
      },
    },
    {
      name: "shared-leaves-no-node-builtins",
      comment: "Browser-safe packages cannot depend on Node.js infrastructure.",
      severity: "error",
      from: { path: "(^|/)packages/(chess|contracts|client)/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "chess-production-no-test-helpers",
      comment: "Position fixtures cannot enter the production chess graph.",
      severity: "error",
      from: { path: "(^|/)packages/chess/src/", pathNot: "\\.test\\.ts$" },
      to: { path: "(^|/)packages/chess/(test/|src/.*\\.test\\.ts$)" },
    },
    {
      name: "database-remains-server-only",
      comment: "Database code cannot depend on applications or browser-facing packages.",
      severity: "error",
      from: { path: "(^|/)packages/database/" },
      to: { path: "(^|/)(apps|packages/(contracts|chess|client))/" },
    },
    {
      name: "contracts-public-entrypoint-only",
      comment: "Consumers must import the contracts package through its public entrypoint.",
      severity: "error",
      from: { path: "^(?!packages/contracts/)" },
      to: { path: "(^|/)packages/contracts/src/(?!index\\.ts$)" },
    },
    {
      name: "chess-public-entrypoint-only",
      comment: "Consumers must import the chess package through its public entrypoint.",
      severity: "error",
      from: { path: "^(?!packages/chess/)" },
      to: { path: "(^|/)packages/chess/src/(?!index\\.ts$)" },
    },
    {
      name: "database-public-entrypoint-only",
      comment: "Consumers must import the database package through its public entrypoint.",
      severity: "error",
      from: { path: "^(?!packages/database/)" },
      to: { path: "(^|/)packages/database/src/(?!index\\.ts$)" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: {
      conditionNames: ["types", "import", "node", "default"],
      exportsFields: ["exports"],
    },
    // Keep external dependency edges visible, including entrypoints in dist.
    // doNotFollow prevents traversing their implementations.
    exclude: { path: "^(apps|packages)/[^/]+/(coverage|dist)/|^coverage/" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
  },
};

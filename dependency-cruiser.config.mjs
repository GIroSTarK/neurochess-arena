// Only declared feature entrypoints may cross these boundaries. App owns
// route-tree composition; public-game selects the AI or room route entrypoint.
const webFeatureImports = {
  auth: [],
  profile: [
    "auth/account-field",
    "auth/account-frame",
    "auth/action-data",
    "auth/avatar",
    "auth/context",
    "auth/session-actions",
    "auth/use-route-auth-entry",
  ],
  credentials: [
    "auth/account-field",
    "auth/account-frame",
    "auth/password-field",
    "auth/context",
    "auth/use-route-auth-entry",
  ],
  history: ["auth/account-frame", "auth/context"],
  rooms: ["auth/account-access", "auth/account-field", "auth/context"],
  "public-game": [
    "auth/auth-route",
    "auth/context",
    "auth/use-route-auth-entry",
    "credentials/catalog",
    "match/match-route",
    "match/route-data",
    "rooms/room-route",
    "rooms/route-data",
  ],
  match: [
    "auth/account-access",
    "auth/context",
    "credentials/catalog",
    "credentials/use-credentials",
    "setup/arena-setup-screen",
    "setup/controller",
  ],
  setup: ["auth/account-access"],
  sandbox: [],
};
const webFeatures = Object.keys(webFeatureImports).join("|");
const webTestModules = "(^|/)apps/web/src/(test/|.*\\.test\\.[^/]+$)";
const webProductionModules = { path: "(^|/)apps/web/src/", pathNot: webTestModules };
const firstPartyTestModules =
  "(^|/)((apps/[^/]+|packages/[^/]+)/(test/|src/test/)|test/|test-fixtures/)|\\.test\\.[^/]+$";

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: "web-production-no-node-builtins",
      comment: "Browser production modules cannot depend on Node.js infrastructure.",
      severity: "error",
      from: webProductionModules,
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "web-production-no-server-libraries",
      comment: "Server libraries belong behind the API boundary, never in browser production code.",
      severity: "error",
      from: webProductionModules,
      to: {
        path: "(^|/)node_modules/(fastify|fastify-type-provider-zod|@fastify/[^/]+|pg|pg-[^/]+|postgres|drizzle-orm|drizzle-kit|better-auth|pino)(/|$)",
      },
    },
    {
      name: "web-production-no-test-helpers",
      comment: "Test modules may use server infrastructure but cannot enter the production graph.",
      severity: "error",
      from: webProductionModules,
      to: { path: firstPartyTestModules },
    },
    {
      name: "web-no-client-transport",
      comment: "Presentation, shell and browser analysis can use pure client helpers only.",
      severity: "error",
      from: {
        path: "(^|/)apps/web/src/(arena|board|ui|shell|analysis)/",
        pathNot: "\\.test\\.tsx?$",
      },
      to: { path: "(^|/)packages/client/src/(?!presentation\\.ts$)" },
    },
    {
      name: "analysis-no-controllers-or-api",
      comment:
        "Browser analysis receives authorized history; it cannot call commands, providers or feature controllers.",
      severity: "error",
      from: { path: "(^|/)apps/web/src/analysis/", pathNot: "\\.test\\.tsx?$" },
      to: { path: "(^|/)apps/web/src/(?!analysis/)" },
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
      name: "web-routing-no-composition",
      comment:
        "Routing services cannot depend on application wiring, public-game selection or shell presentation.",
      severity: "error",
      from: { path: "(^|/)apps/web/src/routing/", pathNot: "\\.test\\.tsx?$" },
      to: { path: "(^|/)apps/web/src/(app|shell|public-game)/" },
    },
    {
      name: "web-shell-no-features",
      comment: "The shell uses route context and shared UI, never startup wiring or features.",
      severity: "error",
      from: { path: "(^|/)apps/web/src/shell/", pathNot: "\\.test\\.tsx?$" },
      to: { path: `(^|/)apps/web/src/(app|api|${webFeatures})/` },
    },
    {
      name: "web-features-no-app-wiring",
      comment: "Feature routes may use the shared public-page guard, but not application wiring.",
      severity: "error",
      from: { path: `(^|/)apps/web/src/(${webFeatures})/`, pathNot: "\\.test\\.tsx?$" },
      to: {
        path: "(^|/)apps/web/src/app/",
        pathNot: "(^|/)apps/web/src/app/public-page\\.tsx$",
      },
    },
    ...Object.entries(webFeatureImports).map(([feature, allowed]) => ({
      name: `web-${feature}-feature-imports`,
      comment:
        "Feature imports must follow the declared entrypoints; route composition belongs in app.",
      severity: /** @type {const} */ ("error"),
      from: { path: `(^|/)apps/web/src/${feature}/`, pathNot: "\\.test\\.tsx?$" },
      to: {
        path: `(^|/)apps/web/src/(${webFeatures})/`,
        pathNot: `(^|/)apps/web/src/(${feature}/${allowed.length ? `|(${allowed.join("|")})\\.tsx?$` : ""})`,
      },
    })),
    {
      name: "api-production-no-test-helpers",
      comment: "API production cannot depend on test infrastructure, including scripted providers.",
      severity: "error",
      from: { path: "(^|/)apps/api/src/", pathNot: "(^|/)apps/api/src/test/|\\.test\\.[^/]+$" },
      to: { path: firstPartyTestModules },
    },
    {
      name: "operations-production-no-test-helpers",
      comment: "Production monitoring and recovery scripts cannot depend on test infrastructure.",
      severity: "error",
      from: {
        path: "(^|/)scripts/(monitoring|recovery)/",
        pathNot: "(^|/)scripts/(monitoring|recovery)/test/|\\.test\\.[^/]+$",
      },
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
      name: "arena-presentation-no-sandbox",
      comment:
        "Reusable arena, board, and UI components receive data and callbacks from mode adapters.",
      severity: "error",
      from: {
        path: "(^|/)apps/web/src/(arena|board|ui)/",
        pathNot: "\\.test\\.tsx?$",
      },
      to: { path: `(^|/)apps/web/src/(api|${webFeatures})/` },
    },
    {
      name: "gameplay-no-features",
      comment: "Shared gameplay depends on neutral contracts and APIs, never feature owners.",
      severity: "error",
      from: { path: "(^|/)apps/web/src/gameplay/", pathNot: "\\.test\\.tsx?$" },
      to: {
        path: `(^|/)apps/web/src/((app|routing|shell|${webFeatures})/|api/sandbox-client\\.ts$)`,
      },
    },
    {
      name: "ai-match-no-sandbox",
      comment: "The public AI controller cannot depend on Sandbox implementation.",
      severity: "error",
      from: { path: "(^|/)apps/web/src/match/", pathNot: "\\.test\\.tsx?$" },
      to: { path: "(^|/)apps/web/src/(sandbox/|api/sandbox-client\\.ts$)" },
    },
    {
      name: "ai-setup-no-sandbox",
      comment: "AI setup uses its own API and credential boundary, never Sandbox controllers.",
      severity: "error",
      from: { path: "(^|/)apps/web/src/setup/", pathNot: "\\.test\\.tsx?$" },
      to: { path: "(^|/)apps/web/src/sandbox/" },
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
      name: "client-compat-only-sandbox",
      comment: "Public modes and transport tests use the typed client directly.",
      severity: "error",
      from: { pathNot: "(^|/)apps/web/src/api/sandbox-client\\.ts$" },
      to: { path: "(^|/)packages/client/src/compat\\.ts$" },
    },
    {
      name: "client-public-entrypoints-only",
      severity: "error",
      from: { pathNot: "(^|/)packages/client/" },
      to: { path: "(^|/)packages/client/src/(?!(index|compat|presentation)\\.ts$)" },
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

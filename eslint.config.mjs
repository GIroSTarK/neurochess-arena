import { createEslintConfig } from "@neurochess/config/eslint";

// Identity needs the factory locally. no-restricted-imports cannot distinguish
// a private import from one exported later under another name.
const privateClientFactory = {
  meta: { schema: [] },
  create(context) {
    function report(node) {
      context.report({ node, message: "Keep createClient private to identity." });
    }

    return {
      'ExportAllDeclaration[source.value="@neurochess/client"]': report,
      'ExportNamedDeclaration[source.value="@neurochess/client"]'(node) {
        for (const { local } of node.specifiers) {
          if ((local.name ?? local.value) === "createClient") report(local);
        }
      },
      'ImportDeclaration[source.value="@neurochess/client"]'(node) {
        for (const specifier of node.specifiers) {
          if (
            specifier.type !== "ImportNamespaceSpecifier" &&
            (specifier.imported?.name ?? specifier.imported?.value) !== "createClient"
          ) {
            continue;
          }

          const [binding] = context.sourceCode.getDeclaredVariables(specifier);

          for (const { identifier } of binding.references) {
            let parent = identifier.parent;

            if (parent.type === "MemberExpression") {
              if ((parent.property.name ?? parent.property.value) !== "createClient") continue;
              parent = parent.parent;
            }

            if (
              parent.type === "ExportSpecifier" ||
              parent.type === "ExportDefaultDeclaration" ||
              (parent.type === "VariableDeclarator" &&
                parent.parent.parent.type === "ExportNamedDeclaration")
            ) {
              report(identifier);
            }
          }
        }
      },
    };
  },
};

export default [
  ...createEslintConfig({ rootDirectory: import.meta.dirname }),
  {
    files: ["apps/web/src/identity/**/*.{ts,tsx}"],
    plugins: { web: { rules: { "private-client-factory": privateClientFactory } } },
    rules: { "web/private-client-factory": "error" },
  },
  {
    files: ["apps/web/src/main.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            'Program > :first-child:not(ImportDeclaration[source.value="./configure-zod"][specifiers.length=0])',
          message: "Import ./configure-zod first so schemas are constructed with JIT disabled.",
        },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    ignores: ["apps/web/src/identity/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@neurochess/client",
              importNames: ["createClient"],
              message:
                "Only identity creates clients. Use the operations supplied by the current scope.",
            },
            {
              name: "@neurochess/chess",
              allowImportNames: ["replayPositions"],
              message: "Analysis may only replay server-authorized positions.",
            },
          ],
        },
      ],
    },
  },
];

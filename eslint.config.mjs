import { createEslintConfig } from "@neurochess/config/eslint";

export default [
  ...createEslintConfig({ rootDirectory: import.meta.dirname }),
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
          ],
        },
      ],
    },
  },
];

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

const MAX_PARAMS = 5;
const functionWithTooManyParams = (node) => `${node}[params.length>${MAX_PARAMS}]`;

export default tseslint.config(
  { ignores: [".*/**", "**/dist/**", "**/node_modules/**", "apps/server/drizzle/**", "docs/**", "integrations/**", "**/*.config.*"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "no-var": "error",
      // Off on purpose: the house style declares loop variables with let (see CONTRIBUTING.md).
      "prefer-const": "off",
      eqeqeq: ["error", "smart"],
      complexity: ["error", 15],
      "max-depth": ["error", 3],
      "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
      // Like max-params, but constructors are exempt: NestJS injects services through them.
      "no-restricted-syntax": ["error",
        { selector: functionWithTooManyParams("FunctionDeclaration"), message: `At most ${MAX_PARAMS} parameters: pass an object.` },
        { selector: functionWithTooManyParams("ArrowFunctionExpression"), message: `At most ${MAX_PARAMS} parameters: pass an object.` },
        { selector: `MethodDefinition[kind!='constructor'] > ${functionWithTooManyParams("FunctionExpression")}`, message: `At most ${MAX_PARAMS} parameters: pass an object.` },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["apps/web/**/*.tsx"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // React Compiler diagnostics: the app does not use the compiler.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",
    },
  },
  { files: ["apps/*/test/**", "apps/**/*.test.ts", "apps/web/src/i18n/en.ts", "apps/web/src/i18n/it.ts"], rules: { "max-lines": "off" } },
);

import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["node_modules/**", "artifacts/**", ".local/**", "coverage/**", "desktop/dist/**", "desktop/release/**", "desktop/node_modules/**"] },
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: {
      sourceType: "commonjs",
      ecmaVersion: 2023,
      globals: { ...globals.node }
    },
    rules: {
      "no-console": "error",
      "no-unused-vars": ["warn", { args: "after-used", caughtErrors: "none" }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error"
    }
  },
  {
    // The website script runs in the browser (it needs document, not require).
    files: ["public/**/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser } }
  },
  {
    // The window of the desktop application: modules in a page without Node.
    files: ["desktop/ui/**/*.mjs"],
    languageOptions: { sourceType: "module", ecmaVersion: 2023, globals: { ...globals.browser } },
    rules: { "no-console": "error", eqeqeq: ["error", "always", { null: "ignore" }], "prefer-const": "error" }
  },
  {
    // The logger and the interactive session script write to the console on purpose.
    files: ["src/utils/logger.js", "scripts/create-telegram-session.js", "tests/**/*.js"],
    rules: { "no-console": "off" }
  }
];

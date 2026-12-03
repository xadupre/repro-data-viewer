import js from "@eslint/js";
import globals from "globals";
import ts from "typescript-eslint";

export default ts.config(
  { ignores: ["dist/**", "node_modules/**", "native/build*/**", "*.vsix"] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ["**/*.{js,mjs,ts}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["media/*.js"],
    languageOptions: {
      globals: { ...globals.browser, acquireVsCodeApi: "readonly" },
    },
  },
);

import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    // data/ anywhere (docker/data from docker compose belongs to the container user, uid 10001,
    // and can't be read here), releases and updates are made by PortBee, not code to lint.
    ignores: [
      "dist/**",
      ".output/**",
      ".nitro/**",
      "node_modules/**",
      "src/routeTree.gen.ts",
      "**/data/**",
      "releases/**",
      "updates/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  // TanStack route files export the Route object next to their components, by design.
  {
    files: ["src/routes/**"],
    rules: { "react-refresh/only-export-components": "off" },
  },
  // Turn off rules that clash with Prettier formatting.
  prettier,
);

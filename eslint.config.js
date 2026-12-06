import css from "@eslint/css";
import js from "@eslint/js";
import json from "@eslint/json";
import hono from "@hono/eslint-config";
import { plugin as shadcn } from "@shadcn/lint";
import vitest from "@vitest/eslint-plugin";
import jestDom from "eslint-plugin-jest-dom";
import reactDoctor from "eslint-plugin-react-doctor";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import testingLibrary from "eslint-plugin-testing-library";
import { defineConfig } from "eslint/config";
import globals from "globals";
import { tailwind4 } from "tailwind-csstree";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: [
      ".agents/**",
      ".e2e-state/**",
      ".react-router/**",
      ".wrangler/**",
      "blob-report/**",
      "build/**",
      "coverage/**",
      "data/**",
      "dist/**",
      "playwright-report/**",
      "test-results/**",
    ],
  },
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx,mts,cts}"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  {
    files: ["src/worker/**/*.ts"],
    extends: hono,
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [
      tseslint.configs.recommendedTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.flat["recommended-latest"].rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  {
    files: ["**/*.json"],
    ignores: ["tsconfig.json"],
    plugins: { json },
    language: "json/json",
    extends: ["json/recommended"],
  },
  {
    files: ["**/*.jsonc", "tsconfig.json"],
    plugins: { json },
    language: "json/jsonc",
    languageOptions: { allowTrailingCommas: true },
    extends: ["json/recommended"],
  },
  {
    ...reactDoctor.configs.recommended,
    files: ["src/client/**/*.{ts,tsx}"],
    settings: {
      "react-doctor": {
        ...reactDoctor.configs.recommended.settings["react-doctor"],
        capabilities: [
          "client-only",
          "pre-es2023",
          "react",
          "react:17",
          "react:18",
          "react:19",
          "react:19.2",
          "react-compiler",
          "tailwind",
          "tailwind:3.4",
          "tailwind:4",
          "tanstack-table",
          "typescript",
          "vite",
          "zod",
          "zod:4",
        ],
      },
    },
  },
  {
    files: ["src/client/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { shadcn },
    settings: {
      shadcn: { componentImports: ["^\\./(?:components/)?ui/"] },
    },
    rules: {
      "shadcn/no-arbitrary-values": ["error", { allow: ["layout"] }],
      "shadcn/no-inline-styles": "error",
      "shadcn/no-raw-colors": "error",
      "shadcn/no-restyle": ["error", { allow: ["layout"] }],
      "shadcn/no-unknown-classes": "error",
      "shadcn/require-static-classes": "error",
    },
  },
  {
    ...vitest.configs.recommended,
    files: ["{scripts,src,test}/**/*.test.{ts,tsx}"],
  },
  {
    ...testingLibrary.configs["flat/react"],
    files: ["src/client/**/*.test.{ts,tsx}"],
  },
  {
    ...jestDom.configs["flat/recommended"],
    files: ["src/client/**/*.test.{ts,tsx}"],
  },
  {
    files: ["**/*.css"],
    plugins: { css },
    language: "css/css",
    languageOptions: { customSyntax: tailwind4 },
    extends: ["css/recommended"],
    rules: {
      // Tailwind theme tokens and inline styles can supply custom properties.
      "css/no-invalid-properties": ["error", { allowUnknownVariables: true }],
    },
  },
);

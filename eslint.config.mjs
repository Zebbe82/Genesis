import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Public APIs retain these explicitly unused arguments for compatibility.
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["desktop/**/*.js"],
    rules: {
      // Electron's main process and sandboxed preload use CommonJS.
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "desktop/dist/**",
    "desktop/server-bundle/**",
    "desktop/node-runtime/**",
    "desktop/upscaler/**",
    "data/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

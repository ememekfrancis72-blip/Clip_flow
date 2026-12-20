import { defineConfig, globalIgnores } from "eslint/config";
import { FlatCompat } from "@eslint/eslintrc";
import path from "node:path";
import { fileURLToPath } from "node:url";

// eslint-config-next 15 ships a legacy (eslintrc) shareable config, so it is
// loaded through FlatCompat for the flat config this repo uses.
const compat = new FlatCompat({
  baseDirectory: path.dirname(fileURLToPath(import.meta.url)),
});

export default defineConfig([
  ...compat.extends("next/core-web-vitals"),
  {
    rules: {
      // The app intentionally uses <img> for signed, expiring API URLs.
      "@next/next/no-img-element": "off",
      // Apostrophes in marketing copy are valid JSX text.
      "react/no-unescaped-entities": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".venv/**",
    "models/**",
    "freebuff-sites-build/**",
    ".wrangler/**",
    ".open-next/**",
    "artifacts/**",
    ".eval/**",
    "scripts/**",
    "freebuff.open-next.config.ts",
  ]),
]);

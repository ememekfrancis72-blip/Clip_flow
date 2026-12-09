import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextVitals,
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

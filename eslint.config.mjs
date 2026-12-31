import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", ".next-phase4-validation/**", ".next-phase5-validation/**", ".next-phase5-integration/**", ".tmp/**", "tmp/**", ".temp/**", "out/**", "build/**", "next-env.d.ts"]),
]);

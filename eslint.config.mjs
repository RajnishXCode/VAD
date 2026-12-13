import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // VAD model and ONNX Runtime files copied from their npm packages by
    // `pnpm sync:vad-assets`.
    "public/models/**",
    // Generated from onnxruntime-web by `pnpm sync:vad-assets`.
    "src/engine/vad/runtime/**",
  ]),
]);

export default eslintConfig;

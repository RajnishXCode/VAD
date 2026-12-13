import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
    resolveAlias: {
      // ONNX Runtime's worker, which runs VAD inference, cannot start from a
      // bundled chunk. This points the library at a project-local copy that
      // `pnpm sync:vad-assets` generates from the installed package. See
      // scripts/ort-proxy-worker-patch.mjs.
      "onnxruntime-web/wasm": "./src/engine/vad/runtime/ort.wasm.bundle.min.mjs",
    },
  },
};

export default nextConfig;

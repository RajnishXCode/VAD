// Prepares the Silero VAD model and the ONNX Runtime Web files that
// @ricky0123/vad-web needs. Re-run after upgrading either package:
//
//   pnpm sync:vad-assets
//
// It writes:
// - public/models/vad/: every file the browser fetches at runtime, so nothing is
//   requested from a CDN.
// - src/engine/vad/runtime/: the ONNX Runtime module that next.config.ts loads
//   instead of the package's, patched so its inference worker can start.
//
// The file names are read from the installed packages, so a new version that
// renames or removes a file fails this script instead of breaking at runtime.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ORT_RUNTIME_FILE, patchOrtRuntime } from "./ort-proxy-worker-patch.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = join(projectRoot, "public", "models", "vad");

const require = createRequire(join(projectRoot, "package.json"));

const vadPackageJson = require.resolve("@ricky0123/vad-web/package.json");
const vadPackageDir = dirname(vadPackageJson);
const vadVersion = JSON.parse(readFileSync(vadPackageJson, "utf8")).version;

// onnxruntime-web is a transitive dependency, so resolve it from vad-web's own
// dependency tree instead of the project root.
const requireFromVad = createRequire(vadPackageJson);
const ortWasmEntry = requireFromVad.resolve("onnxruntime-web/wasm");
const ortDistDir = dirname(ortWasmEntry);
const ortVersion = JSON.parse(
  readFileSync(join(ortDistDir, "..", "package.json"), "utf8"),
).version;

// Model to self-host. Mirrors `modelFiles` in vad-web's dist/real-time-vad.js.
const VAD_MODEL = "v5";
const MODEL_FILES = {
  legacy: "silero_vad_legacy.onnx",
  v5: "silero_vad_v5.onnx",
  v6: "silero_vad_v6.onnx",
};

// ort's non-JSEP WASM build, the one bundled by the "onnxruntime-web/wasm" entry.
// Mirrors the file names in dist/ort.wasm.bundle.min.mjs of the installed version.
const ORT_FILES = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];

const sources = [
  { file: MODEL_FILES[VAD_MODEL], from: join(vadPackageDir, "dist"), sourcePackage: `@ricky0123/vad-web@${vadVersion}` },
  { file: "vad.worklet.bundle.min.js", from: join(vadPackageDir, "dist"), sourcePackage: `@ricky0123/vad-web@${vadVersion}` },
  ...ORT_FILES.map((file) => ({ file, from: ortDistDir, sourcePackage: `onnxruntime-web@${ortVersion}` })),
];

mkdirSync(outputDir, { recursive: true });

const manifest = [];
for (const { file, from, sourcePackage } of sources) {
  const sourcePath = join(from, file);
  if (!existsSync(sourcePath)) {
    console.error(`Missing ${file} in ${sourcePackage} (${from}).`);
    console.error("The package's runtime asset names may have changed; update scripts/sync-vad-assets.mjs and src/engine/vad/silero-vad.ts.");
    process.exit(1);
  }
  const targetPath = join(outputDir, file);
  copyFileSync(sourcePath, targetPath);
  const bytes = statSync(targetPath).size;
  manifest.push({
    file,
    package: sourcePackage,
    bytes,
    sha256: createHash("sha256").update(readFileSync(targetPath)).digest("hex"),
  });
  console.log(`copied ${file} (${(bytes / 1024 / 1024).toFixed(2)} MB) from ${sourcePackage}`);
}

// The runtime module the app bundles. `onnxruntime-web/wasm` is aliased to it
// in next.config.ts.
const runtimeTarget = join(projectRoot, "src", "engine", "vad", "runtime", ORT_RUNTIME_FILE);
mkdirSync(dirname(runtimeTarget), { recursive: true });
writeFileSync(runtimeTarget, patchOrtRuntime(readFileSync(join(ortDistDir, ORT_RUNTIME_FILE), "utf8")));
console.log(`generated src/engine/vad/runtime/${ORT_RUNTIME_FILE} (patched) from onnxruntime-web@${ortVersion}`);

writeFileSync(
  join(outputDir, "manifest.json"),
  `${JSON.stringify({ model: VAD_MODEL, generatedBy: "scripts/sync-vad-assets.mjs", assets: manifest }, null, 2)}\n`,
);
console.log(`wrote public/models/vad/manifest.json`);

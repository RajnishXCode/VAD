import { releaseMicrophoneStream } from "@/engine/audio/microphone";
import { SpeechEngineError, type VadConfig } from "@/engine/types/engine";

/**
 * Directory that holds the Silero VAD model, the VAD AudioWorklet and the ONNX
 * Runtime Web files. Populated by `pnpm sync:vad-assets`; see the script for the
 * exact source of each file.
 */
export const VAD_ASSET_BASE_PATH = "/models/vad/";

/** AudioWorklet bundle shipped by `@ricky0123/vad-web`; it captures and resamples to 16 kHz. */
const VAD_WORKLET_FILE = "vad.worklet.bundle.min.js";
/** Silero VAD v5 model shipped by `@ricky0123/vad-web`. */
const VAD_MODEL = "v5";
const VAD_MODEL_FILE = "silero_vad_v5.onnx";
/** ONNX Runtime Web WASM loader and binary, fetched by the runtime itself. */
const ORT_WASM_MODULE_FILE = "ort-wasm-simd-threaded.mjs";
const ORT_WASM_BINARY_FILE = "ort-wasm-simd-threaded.wasm";

/** Every file the engine requests at runtime. */
export const VAD_ASSET_FILES = [
  VAD_WORKLET_FILE,
  VAD_MODEL_FILE,
  ORT_WASM_MODULE_FILE,
  ORT_WASM_BINARY_FILE,
] as const;

export interface VadHandlers {
  /** Speech was detected. May still turn out to be a misfire. */
  onSpeechStart(): void;
  /** A complete speech segment: mono Float32 samples at 16 kHz. */
  onSpeechEnd(audio: Float32Array): void;
  /** Speech start was followed by less than `minSpeechMs` of speech; no segment is emitted. */
  onSpeechMisfire(): void;
}

/** Thin lifecycle over a `MicVAD` instance. */
export interface VadController {
  /** Begins analysing `stream`, which this call transfers to the VAD. */
  start(stream: MediaStream): Promise<void>;
  /** Stops analysing and releases the microphone stream. */
  stop(): Promise<void>;
  /** Releases the model, audio nodes and AudioContext. */
  destroy(): Promise<void>;
}

function assertValidVadConfig(config: VadConfig): void {
  const fail = (message: string): never => {
    throw new SpeechEngineError("configuration", `Invalid VAD configuration: ${message}`);
  };
  if (config.positiveSpeechThreshold < 0 || config.positiveSpeechThreshold > 1) {
    fail("positiveSpeechThreshold must be between 0 and 1.");
  }
  if (config.negativeSpeechThreshold < 0 || config.negativeSpeechThreshold > config.positiveSpeechThreshold) {
    fail("negativeSpeechThreshold must be between 0 and positiveSpeechThreshold.");
  }
  for (const key of ["redemptionMs", "preSpeechPadMs", "minSpeechMs"] as const) {
    if (config[key] < 0) {
      fail(`${key} must not be negative.`);
    }
  }
}

/** Fails early with a clear message when a runtime asset is not served locally. */
export async function verifyVadAssets(): Promise<void> {
  const missing: string[] = [];
  await Promise.all(
    VAD_ASSET_FILES.map(async (file) => {
      const url = VAD_ASSET_BASE_PATH + file;
      try {
        const response = await fetch(url, { method: "HEAD" });
        if (!response.ok) {
          missing.push(`${url} (HTTP ${response.status})`);
        }
      } catch {
        missing.push(url);
      }
    }),
  );
  if (missing.length > 0) {
    throw new SpeechEngineError(
      "initialization",
      `VAD assets are not available locally: ${missing.join(", ")}. Run "pnpm sync:vad-assets".`,
    );
  }
}

/**
 * Loads the Silero VAD model through `@ricky0123/vad-web`.
 *
 * `@ricky0123/vad-web` has no inference worker of its own: its only worker is an
 * AudioWorklet that captures and resamples audio. Model inference is moved into a
 * Web Worker by enabling ONNX Runtime Web's proxy mode (`env.wasm.proxy`), which
 * makes every session call run in a dedicated worker instead of the main thread.
 *
 * The package is imported dynamically so that ONNX Runtime is only downloaded by
 * the browser and never evaluated during server rendering.
 */
export async function createSileroVad(config: VadConfig, handlers: VadHandlers): Promise<VadController> {
  assertValidVadConfig(config);

  const { MicVAD } = await import("@ricky0123/vad-web");

  // The engine acquires the microphone itself (so permission errors are reported
  // before the VAD is involved) and hands the stream over on start().
  let pendingStream: MediaStream | null = null;
  const takeStream = async (): Promise<MediaStream> => {
    const stream = pendingStream;
    pendingStream = null;
    if (!stream) {
      throw new SpeechEngineError("invalid-state", "The VAD was started without a microphone stream.");
    }
    return stream;
  };

  const micVad = await MicVAD.new({
    startOnLoad: false,
    model: VAD_MODEL,
    baseAssetPath: VAD_ASSET_BASE_PATH,
    onnxWASMBasePath: VAD_ASSET_BASE_PATH,
    getStream: takeStream,
    resumeStream: takeStream,
    pauseStream: async (stream) => releaseMicrophoneStream(stream),
    ...config,
    onSpeechStart: handlers.onSpeechStart,
    onSpeechEnd: (audio) => handlers.onSpeechEnd(audio),
    onVADMisfire: handlers.onSpeechMisfire,
    onFrameProcessed: () => {},
    onSpeechRealStart: () => {},
    ortConfig: (ort) => {
      ort.env.logLevel = "error";
      // Run model inference in ONNX Runtime's proxy Web Worker.
      ort.env.wasm.proxy = true;
    },
  });

  let started = false;

  return {
    async start(stream) {
      pendingStream = stream;
      await micVad.start();
      started = true;
    },
    async stop() {
      await micVad.pause();
    },
    async destroy() {
      if (!started) {
        // vad-web 0.0.31 throws from destroy() before releasing anything unless
        // start() completed once, so its model session stays loaded until the
        // page unloads. Still try, because a partially started instance releases
        // what it created before throwing.
        try {
          await micVad.destroy();
        } catch {
          console.warn("[vad] VAD destroyed before a completed start; its model session stays loaded until the page unloads.");
        }
        return;
      }
      await micVad.destroy();
    },
  };
}

# Real-Time Speech Engine

A reusable, browser-based audio capture and speech detection engine built with
Next.js, TypeScript, Silero VAD and ONNX Runtime Web. Everything runs locally in
the browser; audio is never uploaded anywhere.

Milestone 1 covers voice activity detection only: no speech recognition or
transcription.

## Requirements

- A browser with AudioWorklet, WebAssembly SIMD and `getUserMedia` (current
  Chrome, Edge, Firefox or Safari).
- Microphone access requires a secure context: `https` or `localhost`.
- The first visit downloads about 17 MB of VAD model and runtime assets from the
  app itself. Nothing is fetched from a CDN.

## Getting started

```bash
pnpm install
pnpm dev        # http://localhost:3000
```

Other commands:

```bash
pnpm build              # production build
pnpm start              # serve the production build
pnpm lint               # ESLint
pnpm exec tsc --noEmit   # type check
pnpm sync:vad-assets    # regenerate model/runtime assets (see below)
pnpm verify:browser     # end-to-end check in headless Chrome (see below)
```

## Using the dashboard

`Initialize` loads the VAD model. `Start` requests the microphone and begins
detecting speech. `Stop` releases the microphone. `Dispose` unloads everything
and returns the engine to its initial state. The page shows the engine,
microphone and VAD status, the number of speech segments, their metadata
history, errors, and the most recent speech callback. Each segment in the
history can be played back (and stopped) with its `Play` button.

## Architecture

```
src/
  engine/
    audio/microphone.ts          getUserMedia, typed permission/device errors, stream release
    vad/silero-vad.ts            @ricky0123/vad-web integration, asset paths, worker inference
    vad/runtime/                ONNX Runtime module, generated (see below)
    pipeline/segment-manager.ts bounded in-memory store of 16 kHz speech segments
    pipeline/speech-engine.ts   SpeechEngine: coordinates capture, VAD and segments
    types/audio.ts              SpeechSegment and audio constants
    types/engine.ts             configuration, snapshot and event types
  hooks/use-speech-engine.ts    owns an engine per component, mirrors it into React
  hooks/use-segment-playback.ts plays stored segments through one AudioContext
  components/                  dashboard UI (controls, status, segment list)
```

The engine (`createSpeechEngine`) is independent of React and of the dashboard:

```ts
const engine = createSpeechEngine({ vad: { positiveSpeechThreshold: 0.4 }, maxSegments: 20 });
const off = engine.onSpeechEnd((segment) => {
  // segment.audio: Float32Array, 16 kHz, segment.durationMs, segment.sampleCount ...
});
await engine.initialize();
await engine.start();
// ...
await engine.stop();
off();
await engine.dispose();
```

- `initialize()`, `start()`, `stop()` and `dispose()` are safe to call
  repeatedly and in rapid succession: they are carried out one at a time in call
  order, and duplicate starts never open a second microphone stream.
- `onSpeechStart`, `onSpeechEnd`, `onError` and `onStateChange` return their
  unsubscribe function.
- Segments keep their PCM audio in memory, so the history is capped
  (`maxSegments`, default 50). `clearSegments()` frees it.
- The microphone track, AudioContext, VAD session and worker are released by
  `stop()` and `dispose()`.

### How inference is executed

`@ricky0123/vad-web` has no inference worker of its own. Its only worker is an
AudioWorklet that captures microphone audio and resamples it to 16 kHz.
Inference is moved off the main thread with ONNX Runtime Web's proxy mode
(`ort.env.wasm.proxy = true`, set through the package's `ortConfig` option),
which runs every model session call in a dedicated Web Worker.

That worker starts itself from ONNX Runtime's own script URL, which cannot work
from a bundled Turbopack chunk (the chunk only registers modules; the Turbopack
runtime executes them). `pnpm sync:vad-assets` therefore generates a patched copy
of the runtime in `src/engine/vad/runtime/`, aliased in `next.config.ts`, whose
worker URL is a standalone static asset. See `scripts/ort-proxy-worker-patch.mjs`.

`patches/@ricky0123__vad-web@0.0.31.patch` fixes a second incompatibility with
proxy mode: the package reuses the same sample-rate tensor for every inference,
but proxy mode transfers input buffers to the worker, so every frame after the
first failed with `DataCloneError`.

## Model and runtime assets

The browser loads everything from `public/models/vad/`:

| File                          | Source                                                  |
| ----------------------------- | ------------------------------------------------------- |
| `silero_vad_v5.onnx`          | `@ricky0123/vad-web` (Silero VAD v5 model)               |
| `vad.worklet.bundle.min.js`    | `@ricky0123/vad-web` (capture + resampling AudioWorklet) |
| `ort-wasm-simd-threaded.mjs`   | `onnxruntime-web` (WASM loader)                          |
| `ort-wasm-simd-threaded.wasm`  | `onnxruntime-web` (WASM runtime)                         |
| `manifest.json`               | generated: version, size and sha256 of each file        |

`src/engine/vad/silero-vad.ts` sets `baseAssetPath` and `onnxWASMBasePath` to
`/models/vad/`, and the engine checks that all four files are served before
initializing.

### Updating the assets after a dependency upgrade

1. Upgrade the package: `pnpm up @ricky0123/vad-web` (or `onnxruntime-web`).
2. `pnpm install`. If the VAD patch no longer applies, pnpm reports it: update
   `patches/@ricky0123__vad-web@<version>.patch` (e.g. with
   `pnpm patch @ricky0123/vad-web@<version>`) so the per-frame sample-rate tensor
   fix is kept.
3. `pnpm sync:vad-assets`. It copies the files from the installed packages,
   rewrites `manifest.json` and regenerates the patched runtime module. It fails
   with an explanation if a file was renamed or the runtime no longer matches the
   patterns the patch relies on; in that case update
   `scripts/sync-vad-assets.mjs` / `scripts/ort-proxy-worker-patch.mjs` first.
4. `pnpm verify:browser` against a fresh `pnpm build && pnpm start`.

The model variant (`v5`) is set in `scripts/sync-vad-assets.mjs` and
`src/engine/vad/silero-vad.ts`; both must match.

## Browser verification

`pnpm verify:browser` drives headless Chrome over the DevTools protocol
(`scripts/verify-browser.mjs`, no extra dependencies). It launches Chrome with a
fake microphone playing a synthesized speech recording and checks, against the
production build served on port 3100:

- initialization, and that no microphone is requested before Start;
- the ONNX Runtime proxy worker is running and fetches the WASM files itself;
- the VAD AudioWorklet is running;
- exactly one microphone stream, released on Stop;
- speech-start/speech-end callbacks and segment metadata (16 kHz, frame-aligned
  sample counts, duration = samples / 16);
- segment playback runs for the segment's duration and can be stopped early;
- rapid Start/Stop sequences, dispose and re-initialize;
- every network request is same-origin (no CDN), with no console errors;
- a denied microphone permission is reported and leaves the engine reusable.

The test browser runs with `--no-sandbox` and a fake microphone. Those flags
affect only the throwaway test browser, never the application.

## Known limitations

- Audio segments are 16 kHz mono. The microphone's native rate is shown in the
  dashboard but is resampled by the VAD package.
- The bundled `onnxruntime-web` only ships the threaded WASM build. Without
  cross-origin isolation the browser falls back to a single thread, which is
  fine for Silero VAD.
- `MicVAD.destroy()` in `@ricky0123/vad-web` 0.0.31 throws unless `start()`
  completed once, so disposing an engine that was initialized but never started
  leaves the model session loaded until the page unloads.
- Segment history is in memory only and is lost on reload.

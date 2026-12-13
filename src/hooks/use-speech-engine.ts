"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createSpeechEngine, type SpeechEngine } from "@/engine/pipeline/speech-engine";
import type { SpeechEngineConfig, SpeechEngineSnapshot } from "@/engine/types/engine";

export interface UseSpeechEngineResult {
  engine: SpeechEngine;
  snapshot: SpeechEngineSnapshot;
  /** Failures reject and are also reported through `snapshot.error` and `engine.onError()`. */
  initialize: () => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  dispose: () => Promise<void>;
  clearSegments: () => void;
}

/**
 * Owns a {@link SpeechEngine} for the lifetime of the component and mirrors its
 * state into React. The engine itself runs outside React.
 *
 * `config` is read once, when the engine is created.
 */
export function useSpeechEngine(config: Partial<SpeechEngineConfig> = {}): UseSpeechEngineResult {
  // Creating the engine touches no browser API, so this is safe while rendering
  // and on the server. If React re-runs the effect below (Strict Mode), the
  // engine is disposed and then reused from its uninitialized state.
  const [engine] = useState(() => createSpeechEngine(config));

  const snapshot = useSyncExternalStore(
    (listener) => engine.onStateChange(listener),
    () => engine.getSnapshot(),
    () => engine.getSnapshot(),
  );

  useEffect(() => {
    return () => {
      void engine.dispose().catch((error: unknown) => {
        console.error("[useSpeechEngine] Failed to dispose the speech engine:", error);
      });
    };
  }, [engine]);

  return {
    engine,
    snapshot,
    initialize: () => engine.initialize(),
    start: () => engine.start(),
    stop: () => engine.stop(),
    dispose: () => engine.dispose(),
    clearSegments: () => engine.clearSegments(),
  };
}

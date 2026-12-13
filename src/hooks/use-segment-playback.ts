"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SpeechEngine } from "@/engine/pipeline/speech-engine";

export interface SegmentPlayback {
  /** Id of the segment being played, if any. */
  playingId: number | null;
  play(segmentId: number): Promise<void>;
  stop(): void;
}

/**
 * Plays stored speech segments through one shared AudioContext.
 *
 * The audio itself stays in the engine; this hook only looks a segment up by
 * id, copies it into an AudioBuffer and manages the playback node.
 */
export function useSegmentPlayback(engine: SpeechEngine): SegmentPlayback {
  const [playingId, setPlayingId] = useState<number | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);

  const stop = useCallback(() => {
    const source = sourceRef.current;
    sourceRef.current = null;
    setPlayingId(null);
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped: nothing to release.
      }
    }
  }, []);

  const play = useCallback(
    async (segmentId: number) => {
      const segment = engine.getSegments().find((candidate) => candidate.id === segmentId);
      if (!segment) {
        return;
      }
      stop();

      // Browsers only allow audio after a user gesture, and play() is called
      // from a click handler.
      const context = (contextRef.current ??= new AudioContext());
      if (context.state === "suspended") {
        await context.resume();
      }

      const buffer = context.createBuffer(1, segment.audio.length, segment.sampleRate);
      buffer.getChannelData(0).set(segment.audio);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        if (sourceRef.current === source) {
          sourceRef.current = null;
          setPlayingId(null);
        }
      };

      sourceRef.current = source;
      setPlayingId(segmentId);
      source.start();
    },
    [engine, stop],
  );

  // Release the playback node and the AudioContext when the component unmounts.
  useEffect(() => {
    const context = contextRef;
    return () => {
      const source = sourceRef.current;
      sourceRef.current = null;
      if (source) {
        source.onended = null;
        try {
          source.stop();
        } catch {
          // Already stopped.
        }
      }
      void context.current?.close();
      context.current = null;
    };
  }, []);

  return { playingId, play, stop };
}

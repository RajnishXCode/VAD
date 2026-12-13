/**
 * Sample rate of every speech segment the engine emits.
 *
 * Silero VAD runs on 16 kHz audio. `@ricky0123/vad-web` resamples the
 * microphone input to this rate inside its AudioWorklet (or its
 * ScriptProcessor fallback), so segments arrive here already at 16 kHz
 * regardless of the microphone's native rate.
 */
export const TARGET_SAMPLE_RATE = 16000;

/** Samples per Silero VAD v5 frame. Segment lengths are always a multiple of this. */
export const VAD_FRAME_SAMPLES = 512;

/** A contiguous piece of 16 kHz mono audio that the VAD classified as speech. */
export interface SpeechSegment {
  /** Unique within the engine instance; increases by one per segment. */
  id: number;
  /** Mono PCM samples in [-1, 1] at {@link sampleRate}. */
  audio: Float32Array;
  sampleRate: number;
  sampleCount: number;
  /** Length of {@link audio} in milliseconds. */
  durationMs: number;
  /** Wall-clock time (epoch ms) at which the VAD detected speech start. */
  startedAt: number;
  /** Wall-clock time (epoch ms) at which the VAD detected speech end. */
  endedAt: number;
}

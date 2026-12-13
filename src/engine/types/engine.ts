import type { MicrophoneConstraints, MicrophoneErrorCode } from "@/engine/audio/microphone";
import type { SpeechSegment } from "@/engine/types/audio";

/** Silero VAD thresholds and timing, in the units used by `@ricky0123/vad-web`. */
export interface VadConfig {
  /** Frame speech probability above which a frame counts as speech. 0–1. */
  positiveSpeechThreshold: number;
  /** Frame speech probability below which a frame counts as non-speech. 0–1, ≤ positive threshold. */
  negativeSpeechThreshold: number;
  /** Silence (below the negative threshold) that must pass before speech end is declared. */
  redemptionMs: number;
  /** Audio kept before the detected speech start and included in the segment. */
  preSpeechPadMs: number;
  /** Segments shorter than this are discarded as misfires. */
  minSpeechMs: number;
  /** Whether speech in progress is submitted as a segment when the engine stops. */
  submitUserSpeechOnPause: boolean;
}

/**
 * Same thresholds and timing as `@ricky0123/vad-web`'s own defaults, except for
 * `submitUserSpeechOnPause`, so that stopping the engine keeps speech in progress.
 */
export const DEFAULT_VAD_CONFIG: VadConfig = {
  positiveSpeechThreshold: 0.3,
  negativeSpeechThreshold: 0.25,
  redemptionMs: 1400,
  preSpeechPadMs: 800,
  minSpeechMs: 400,
  submitUserSpeechOnPause: true,
};

export interface SpeechEngineConfig {
  vad: VadConfig;
  microphone: MicrophoneConstraints;
  /** Most recent segments kept in memory. Older ones are dropped. */
  maxSegments: number;
}

export const DEFAULT_SPEECH_ENGINE_CONFIG: SpeechEngineConfig = {
  vad: DEFAULT_VAD_CONFIG,
  microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  maxSegments: 50,
};

export type SpeechEngineInitStatus = "uninitialized" | "initializing" | "ready" | "error";

/** Idle: not capturing. Listening: capturing, no speech detected. Speaking: speech detected. */
export type SpeechEngineActivity = "idle" | "listening" | "speaking";

export type MicrophoneStatus = "idle" | "active" | "denied" | "unavailable" | "unsupported";

export type SpeechEngineErrorCode =
  | MicrophoneErrorCode
  /** The browser ended the microphone track (device removed or permission revoked). */
  | "microphone-ended"
  /** The VAD model or ONNX Runtime assets could not be loaded. */
  | "initialization"
  /** The engine was asked to act before its VAD was loaded. */
  | "invalid-state"
  /** The engine received audio that does not match the expected 16 kHz framing. */
  | "invalid-audio"
  /** A configuration value is out of range. */
  | "configuration"
  /** An unexpected failure. */
  | "runtime";

export class SpeechEngineError extends Error {
  readonly code: SpeechEngineErrorCode;

  constructor(code: SpeechEngineErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SpeechEngineError";
    this.code = code;
  }
}

export interface SpeechEngineSnapshot {
  initStatus: SpeechEngineInitStatus;
  activity: SpeechEngineActivity;
  microphone: MicrophoneStatus;
  /** Native sample rate of the microphone, if the browser reports it. */
  microphoneSampleRate: number | null;
  /** Sample rate of every emitted segment. */
  segmentSampleRate: number;
  /** Total number of segments detected since the engine was created. */
  segmentCount: number;
  latestSegment: SpeechSegmentSummary | null;
  segments: readonly SpeechSegmentSummary[];
  /** The most recent error, if any. Cleared by the next successful `start()`. */
  error: SpeechEngineError | null;
}

/** {@link SpeechSegment} without the audio data, for display and logging. */
export type SpeechSegmentSummary = Omit<SpeechSegment, "audio">;

export interface SpeechEngineEvents {
  speechStart: { timestamp: number };
  speechEnd: SpeechSegment;
  stateChange: SpeechEngineSnapshot;
  error: SpeechEngineError;
}

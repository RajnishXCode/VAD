import { TARGET_SAMPLE_RATE, VAD_FRAME_SAMPLES, type SpeechSegment } from "@/engine/types/audio";
import { SpeechEngineError } from "@/engine/types/engine";

export interface NewSpeechSegment {
  audio: Float32Array;
  startedAt: number;
  endedAt: number;
}

/**
 * Keeps the most recent speech segments in memory.
 *
 * Segments carry their PCM data, so the history is bounded: once `maxSegments`
 * is reached, the oldest segment is dropped and becomes garbage-collectable.
 */
export class SegmentManager {
  private segments: SpeechSegment[] = [];
  private nextId = 1;
  private maxSegments: number;

  constructor(maxSegments: number) {
    this.maxSegments = assertMaxSegments(maxSegments);
  }

  /** Total number of segments ever added (not only those still held). */
  get totalCount(): number {
    return this.nextId - 1;
  }

  get all(): readonly SpeechSegment[] {
    return this.segments;
  }

  get latest(): SpeechSegment | null {
    return this.segments.at(-1) ?? null;
  }

  add({ audio, startedAt, endedAt }: NewSpeechSegment): SpeechSegment {
    // vad-web builds segments from whole 16 kHz frames. A length that is not a
    // whole number of frames means the audio did not come through its resampler.
    if (audio.length === 0 || audio.length % VAD_FRAME_SAMPLES !== 0) {
      throw new SpeechEngineError(
        "invalid-audio",
        `Received ${audio.length} samples, which is not a whole number of ${VAD_FRAME_SAMPLES}-sample 16 kHz frames.`,
      );
    }

    const segment: SpeechSegment = {
      id: this.nextId++,
      audio,
      sampleRate: TARGET_SAMPLE_RATE,
      sampleCount: audio.length,
      durationMs: (audio.length / TARGET_SAMPLE_RATE) * 1000,
      startedAt,
      endedAt,
    };
    this.segments.push(segment);
    if (this.segments.length > this.maxSegments) {
      this.segments.splice(0, this.segments.length - this.maxSegments);
    }
    return segment;
  }

  clear(): void {
    this.segments = [];
  }

  setMaxSegments(maxSegments: number): void {
    this.maxSegments = assertMaxSegments(maxSegments);
    if (this.segments.length > this.maxSegments) {
      this.segments.splice(0, this.segments.length - this.maxSegments);
    }
  }
}

function assertMaxSegments(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new SpeechEngineError("configuration", `maxSegments must be a positive integer, got ${value}.`);
  }
  return value;
}

import {
  DEFAULT_MICROPHONE_CONSTRAINTS,
  getMicrophoneSampleRate,
  MicrophoneError,
  releaseMicrophoneStream,
  requestMicrophoneStream,
} from "@/engine/audio/microphone";
import { SegmentManager } from "@/engine/pipeline/segment-manager";
import { TARGET_SAMPLE_RATE, type SpeechSegment } from "@/engine/types/audio";
import {
  DEFAULT_SPEECH_ENGINE_CONFIG,
  SpeechEngineError,
  type MicrophoneStatus,
  type SpeechEngineActivity,
  type SpeechEngineConfig,
  type SpeechEngineErrorCode,
  type SpeechEngineEvents,
  type SpeechEngineSnapshot,
  type SpeechSegmentSummary,
} from "@/engine/types/engine";
import { createSileroVad, verifyVadAssets, type VadController } from "@/engine/vad/silero-vad";

export interface SpeechEngine {
  /** Loads the VAD model and runtime. Does not request the microphone. Safe to call repeatedly. */
  initialize(): Promise<void>;
  /** Requests the microphone and starts detecting speech. Resolves once listening. */
  start(): Promise<void>;
  /** Releases the microphone and stops detecting speech. Speech in progress is submitted as a
   * segment when `vad.submitUserSpeechOnPause` is set. */
  stop(): Promise<void>;
  /** Releases the model, microphone and all stored segments. The engine returns to its
   * uninitialized state and can be initialized again. */
  dispose(): Promise<void>;

  /** Speech was detected. It may still turn out to be too short to become a segment. */
  onSpeechStart(listener: (event: SpeechEngineEvents["speechStart"]) => void): () => void;
  /** A speech segment was completed. The listener receives the segment with its 16 kHz audio. */
  onSpeechEnd(listener: (segment: SpeechSegment) => void): () => void;
  /** A failure occurred, either in an awaited call or while listening (for example a disconnected microphone). */
  onError(listener: (error: SpeechEngineError) => void): () => void;
  /** Any part of {@link getSnapshot} changed. */
  onStateChange(listener: (snapshot: SpeechEngineSnapshot) => void): () => void;

  getSnapshot(): SpeechEngineSnapshot;
  /** The segments still held in memory, oldest first. */
  getSegments(): readonly SpeechSegment[];
  /** Drops all stored segments so their audio can be garbage-collected. */
  clearSegments(): void;
  /** Sets how many segments are kept in memory. */
  setMaxSegments(maxSegments: number): void;
}

/** Creates a speech engine. Touches no browser API until `initialize()` is called. */
export function createSpeechEngine(config: Partial<SpeechEngineConfig> = {}): SpeechEngine {
  const merged: SpeechEngineConfig = {
    ...DEFAULT_SPEECH_ENGINE_CONFIG,
    ...config,
    vad: { ...DEFAULT_SPEECH_ENGINE_CONFIG.vad, ...config.vad },
    microphone: { ...DEFAULT_MICROPHONE_CONSTRAINTS, ...config.microphone },
  };
  return new BrowserSpeechEngine(merged);
}

/**
 * Coordinates microphone capture, Silero VAD and segment storage.
 *
 * It has no dependency on React, so any browser application can use it. Start,
 * stop and dispose requests are carried out one at a time in call order, which
 * keeps rapid Start/Stop sequences safe.
 */
class BrowserSpeechEngine implements SpeechEngine {
  private readonly config: SpeechEngineConfig;
  private readonly segments: SegmentManager;

  private readonly speechStartListeners = new Set<(event: SpeechEngineEvents["speechStart"]) => void>();
  private readonly speechEndListeners = new Set<(segment: SpeechSegment) => void>();
  private readonly errorListeners = new Set<(error: SpeechEngineError) => void>();
  private readonly stateListeners = new Set<(snapshot: SpeechEngineSnapshot) => void>();

  private vad: VadController | null = null;
  /** Identifies the current VAD instance, so callbacks from a replaced or destroyed instance are ignored. */
  private vadToken = 0;
  private initAttempt: Promise<void> | null = null;
  private speechStartedAt: number | null = null;
  /** Settles when every start/stop/dispose requested so far has finished. */
  private operation: Promise<void> = Promise.resolve();

  private snapshot: SpeechEngineSnapshot = {
    initStatus: "uninitialized",
    activity: "idle",
    microphone: "idle",
    microphoneSampleRate: null,
    segmentSampleRate: TARGET_SAMPLE_RATE,
    segmentCount: 0,
    latestSegment: null,
    segments: [],
    error: null,
  };

  constructor(config: SpeechEngineConfig) {
    this.config = config;
    this.segments = new SegmentManager(config.maxSegments);
  }

  initialize(): Promise<void> {
    if (this.vad) {
      return Promise.resolve();
    }
    // Concurrent calls share one attempt; a failed attempt can be retried.
    this.initAttempt ??= this.loadVad().finally(() => {
      this.initAttempt = null;
    });
    return this.initAttempt;
  }

  start(): Promise<void> {
    return this.run(async () => {
      if (this.snapshot.activity !== "idle") {
        return;
      }
      await this.initialize();

      const vad = this.vad;
      if (!vad) {
        throw new SpeechEngineError("invalid-state", "The VAD is not loaded.");
      }
      const token = this.vadToken;
      let stream: MediaStream | null = null;
      try {
        stream = await requestMicrophoneStream(this.config.microphone);
        const sampleRate = getMicrophoneSampleRate(stream);
        stream.getAudioTracks()[0]?.addEventListener("ended", () => void this.handleMicrophoneEnded(token), {
          once: true,
        });
        await vad.start(stream);
        // The VAD now owns the stream and releases it on stop or destroy.
        stream = null;
        this.update({ microphone: "active", microphoneSampleRate: sampleRate });
      } catch (error) {
        if (stream) {
          releaseMicrophoneStream(stream);
        }
        const failure = this.toEngineError(error);
        this.update({ microphone: this.microphoneStatusAfter(failure.code), microphoneSampleRate: null });
        this.report(failure);
        if (!(error instanceof MicrophoneError)) {
          // vad-web cannot restart an instance whose start() failed; replace it.
          await this.teardownVad();
          this.update({ initStatus: "uninitialized" });
        }
        throw failure;
      }
      this.update({ activity: "listening", error: null });
    });
  }

  stop(): Promise<void> {
    return this.run(async () => {
      if (this.snapshot.activity === "idle" || !this.vad) {
        return;
      }
      try {
        await this.vad.stop();
      } finally {
        this.speechStartedAt = null;
        this.update({ activity: "idle", microphone: "idle", microphoneSampleRate: null });
      }
    });
  }

  dispose(): Promise<void> {
    return this.run(async () => {
      await this.teardownVad();
      this.segments.clear();
      this.update({
        initStatus: "uninitialized",
        activity: "idle",
        microphone: "idle",
        microphoneSampleRate: null,
        segmentCount: 0,
        latestSegment: null,
        segments: [],
        error: null,
      });
    });
  }

  onSpeechStart(listener: (event: SpeechEngineEvents["speechStart"]) => void): () => void {
    return subscribe(this.speechStartListeners, listener);
  }

  onSpeechEnd(listener: (segment: SpeechSegment) => void): () => void {
    return subscribe(this.speechEndListeners, listener);
  }

  onError(listener: (error: SpeechEngineError) => void): () => void {
    return subscribe(this.errorListeners, listener);
  }

  onStateChange(listener: (snapshot: SpeechEngineSnapshot) => void): () => void {
    return subscribe(this.stateListeners, listener);
  }

  getSnapshot(): SpeechEngineSnapshot {
    return this.snapshot;
  }

  getSegments(): readonly SpeechSegment[] {
    return this.segments.all;
  }

  clearSegments(): void {
    this.segments.clear();
    this.syncSegments();
  }

  setMaxSegments(maxSegments: number): void {
    this.segments.setMaxSegments(maxSegments);
    this.syncSegments();
  }

  /** Runs `task` once every previously requested operation has settled. */
  private run(task: () => Promise<void>): Promise<void> {
    const result = this.operation.then(task, task);
    this.operation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async loadVad(): Promise<void> {
    this.update({ initStatus: "initializing" });
    try {
      await verifyVadAssets();
      const token = this.vadToken;
      const vad = await createSileroVad(this.config.vad, {
        onSpeechStart: () => this.handleSpeechStart(token),
        onSpeechEnd: (audio) => this.handleSpeechEnd(audio, token),
        onSpeechMisfire: () => this.handleSpeechMisfire(token),
      });
      if (token !== this.vadToken) {
        // dispose() or a failed start ran while the model was loading and
        // invalidated this instance. Nothing was started, so only the model
        // needs releasing.
        await vad.destroy();
        return;
      }
      this.vad = vad;
      this.update({ initStatus: "ready", error: null });
    } catch (error) {
      const failure = this.toEngineError(error, "initialization");
      this.update({ initStatus: "error", error: failure });
      this.emit(this.errorListeners, failure);
      throw failure;
    }
  }

  private handleSpeechStart(token: number): void {
    if (!this.isCurrentVad(token)) {
      return;
    }
    const timestamp = Date.now();
    this.speechStartedAt = timestamp;
    this.update({ activity: "speaking" });
    this.emit(this.speechStartListeners, { timestamp });
  }

  private handleSpeechEnd(audio: Float32Array, token: number): void {
    if (!this.isCurrentVad(token)) {
      return;
    }
    this.setActivity("listening");
    try {
      const segment = this.segments.add({
        audio,
        startedAt: this.speechStartedAt ?? Date.now(),
        endedAt: Date.now(),
      });
      this.speechStartedAt = null;
      this.syncSegments();
      this.emit(this.speechEndListeners, segment);
    } catch (error) {
      this.report(this.toEngineError(error));
    }
  }

  private handleSpeechMisfire(token: number): void {
    if (!this.isCurrentVad(token)) {
      return;
    }
    this.speechStartedAt = null;
    this.setActivity("listening");
  }

  /** The browser ended the microphone track: the device was removed or its permission revoked. */
  private handleMicrophoneEnded(token: number): void {
    if (!this.isCurrentVad(token) || this.snapshot.activity === "idle") {
      return;
    }
    this.report(new SpeechEngineError("microphone-ended", "The microphone stream ended unexpectedly."));
    // The VAD still believes it is listening; bring it back to a consistent idle state.
    void this.stop().catch(() => undefined);
  }

  private async teardownVad(): Promise<void> {
    const vad = this.vad;
    this.vad = null;
    this.vadToken += 1;
    this.speechStartedAt = null;
    if (vad) {
      await vad.destroy();
    }
  }

  private isCurrentVad(token: number): boolean {
    return this.vad !== null && token === this.vadToken;
  }

  private emit<T>(listeners: Set<(event: T) => void>, event: T): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // A failing listener must not interrupt the engine or the other listeners.
        console.error("[speech-engine] A listener threw an error:", error);
      }
    }
  }

  private update(patch: Partial<SpeechEngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.emit(this.stateListeners, this.snapshot);
  }

  private setActivity(activity: SpeechEngineActivity): void {
    if (this.snapshot.activity !== activity) {
      this.update({ activity });
    }
  }

  private syncSegments(): void {
    this.update({
      segmentCount: this.segments.totalCount,
      latestSegment: this.segments.latest ? toSummary(this.segments.latest) : null,
      segments: this.segments.all.map(toSummary),
    });
  }

  private report(error: SpeechEngineError): void {
    this.update({ error });
    this.emit(this.errorListeners, error);
  }

  private microphoneStatusAfter(code: SpeechEngineErrorCode): MicrophoneStatus {
    switch (code) {
      case "permission-denied":
        return "denied";
      case "not-supported":
        return "unsupported";
      case "not-found":
      case "not-readable":
      case "overconstrained":
      case "unknown":
      case "microphone-ended":
        return "unavailable";
      default:
        return this.snapshot.microphone;
    }
  }

  private toEngineError(error: unknown, fallbackCode: SpeechEngineErrorCode = "runtime"): SpeechEngineError {
    if (error instanceof SpeechEngineError) {
      return error;
    }
    if (error instanceof MicrophoneError) {
      return new SpeechEngineError(error.code, error.message, { cause: error });
    }
    const message = error instanceof Error ? error.message : String(error);
    return new SpeechEngineError(fallbackCode, message, { cause: error });
  }
}

function subscribe<T>(listeners: Set<(event: T) => void>, listener: (event: T) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The segment's metadata without its audio samples. */
function toSummary(segment: SpeechSegment): SpeechSegmentSummary {
  return {
    id: segment.id,
    sampleRate: segment.sampleRate,
    sampleCount: segment.sampleCount,
    durationMs: segment.durationMs,
    startedAt: segment.startedAt,
    endedAt: segment.endedAt,
  };
}

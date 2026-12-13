"use client";

import type { SpeechEngineSnapshot } from "@/engine/types/engine";

const ACTIVITY_LABEL = { idle: "Idle", listening: "Listening", speaking: "Speaking" } as const;
const ACTIVITY_COLOR = { idle: "bg-zinc-400", listening: "bg-amber-400", speaking: "bg-green-500" } as const;

const MICROPHONE_LABEL: Record<SpeechEngineSnapshot["microphone"], string> = {
  idle: "Released",
  active: "Active",
  denied: "Permission denied",
  unavailable: "Unavailable",
  unsupported: "Not supported",
};

/** Engine, microphone and VAD status read from the engine snapshot. */
export function SpeechIndicator({ snapshot }: { snapshot: SpeechEngineSnapshot | null }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
      <dt className="text-zinc-500">Engine</dt>
      <dd id="status-init">{snapshot ? initStatusLabel(snapshot.initStatus) : "Not mounted"}</dd>

      <dt className="text-zinc-500">Microphone</dt>
      <dd id="status-mic">{snapshot ? MICROPHONE_LABEL[snapshot.microphone] : "Unknown"}</dd>

      <dt className="text-zinc-500">VAD</dt>
      <dd id="status-activity" data-activity={snapshot?.activity ?? "unknown"}>
        <span
          aria-hidden="true"
          className={`mr-2 inline-block size-2.5 rounded-full ${snapshot ? ACTIVITY_COLOR[snapshot.activity] : "bg-zinc-400"}`}
        />
        {snapshot ? ACTIVITY_LABEL[snapshot.activity] : "Unknown"}
      </dd>

      <dt className="text-zinc-500">Segment sample rate</dt>
      <dd id="segment-sample-rate">{snapshot ? `${snapshot.segmentSampleRate} Hz` : "—"}</dd>

      <dt className="text-zinc-500">Microphone sample rate</dt>
      <dd id="microphone-sample-rate">
        {snapshot?.microphoneSampleRate ? `${snapshot.microphoneSampleRate} Hz` : "—"}
      </dd>

      <dt className="text-zinc-500">Speech segments</dt>
      <dd id="segment-count">{snapshot?.segmentCount ?? 0}</dd>

      <dt className="text-zinc-500">Latest segment duration</dt>
      <dd id="latest-segment-duration">
        {snapshot?.latestSegment ? `${Math.round(snapshot.latestSegment.durationMs)} ms` : "—"}
      </dd>

      <dt className="text-zinc-500">Error</dt>
      <dd id="error-message" className={snapshot?.error ? "text-red-700 dark:text-red-400" : undefined}>
        {snapshot?.error ? `${snapshot.error.code}: ${snapshot.error.message}` : "None"}
      </dd>
    </dl>
  );
}

function initStatusLabel(status: SpeechEngineSnapshot["initStatus"]): string {
  const labels: Record<SpeechEngineSnapshot["initStatus"], string> = {
    uninitialized: "Uninitialized",
    initializing: "Initializing",
    ready: "Ready",
    error: "Initialization failed",
  };
  return labels[status];
}

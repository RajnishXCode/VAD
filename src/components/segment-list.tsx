"use client";

import type { SpeechSegmentSummary } from "@/engine/types/engine";

export interface SegmentListProps {
  segments: readonly SpeechSegmentSummary[];
  /** Id of the segment currently being played, if any. */
  playingId: number | null;
  onPlay: (segmentId: number) => void;
  onStopPlayback: () => void;
  onClear: () => void;
}

/** Most recently completed segment first. Audio itself stays in the engine. */
export function SegmentList({ segments, playingId, onPlay, onStopPlayback, onClear }: SegmentListProps) {
  const ordered = [...segments].reverse();

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-medium">Segment history ({ordered.length})</h2>
        <button
          type="button"
          id="btn-clear-segments"
          className="rounded border border-zinc-300 px-3 py-1 text-sm disabled:opacity-40 dark:border-zinc-700"
          onClick={onClear}
          disabled={ordered.length === 0}
        >
          Clear
        </button>
      </div>
      {ordered.length === 0 ? (
        <p className="text-sm text-zinc-500">No speech segments detected yet.</p>
      ) : (
        <table className="w-full text-left text-sm" id="segment-list">
          <thead className="text-zinc-500">
            <tr>
              <th className="py-1 pr-4 font-medium">ID</th>
              <th className="py-1 pr-4 font-medium">Start time</th>
              <th className="py-1 pr-4 font-medium">Duration (ms)</th>
              <th className="py-1 pr-4 font-medium">Samples</th>
              <th className="py-1 pr-4 font-medium">Sample rate (Hz)</th>
              <th className="py-1 font-medium">Audio</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((segment) => {
              const playing = segment.id === playingId;
              return (
                <tr key={segment.id} data-segment-id={segment.id}>
                  <td className="py-1 pr-4">{segment.id}</td>
                  <td className="py-1 pr-4">{new Date(segment.startedAt).toLocaleTimeString()}</td>
                  <td className="py-1 pr-4">{Math.round(segment.durationMs)}</td>
                  <td className="py-1 pr-4">{segment.sampleCount}</td>
                  <td className="py-1 pr-4">{segment.sampleRate}</td>
                  <td className="py-1">
                    <button
                      type="button"
                      id={`btn-play-${segment.id}`}
                      className="rounded border border-zinc-300 px-2 py-0.5 text-xs dark:border-zinc-700"
                      aria-label={`${playing ? "Stop" : "Play"} segment ${segment.id}`}
                      onClick={() => (playing ? onStopPlayback() : onPlay(segment.id))}
                    >
                      {playing ? "Stop" : "Play"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

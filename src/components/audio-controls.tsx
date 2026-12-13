"use client";

export interface AudioControlsProps {
  initStatus: string;
  activity: "idle" | "listening" | "speaking";
  onInitialize: () => void;
  onStart: () => void;
  onStop: () => void;
  onDispose: () => void;
}

/** Initialize, Start and Stop controls. Buttons reflect engine state; the engine itself sequences rapid clicks. */
export function AudioControls({
  initStatus,
  activity,
  onInitialize,
  onStart,
  onStop,
  onDispose,
}: AudioControlsProps) {
  const running = activity !== "idle";

  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        id="btn-initialize"
        className="rounded border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-zinc-700"
        onClick={onInitialize}
        disabled={running || initStatus === "initializing" || initStatus === "ready"}
      >
        Initialize
      </button>
      <button
        type="button"
        id="btn-start"
        className="rounded bg-zinc-900 px-3 py-1.5 text-sm text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-black"
        onClick={onStart}
        disabled={running || initStatus === "initializing"}
      >
        Start
      </button>
      <button
        type="button"
        id="btn-stop"
        className="rounded border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-zinc-700"
        onClick={onStop}
        disabled={!running}
      >
        Stop
      </button>
      <button
        type="button"
        id="btn-dispose"
        className="rounded border border-red-300 px-3 py-1.5 text-sm text-red-700 disabled:opacity-40 dark:border-red-900 dark:text-red-400"
        onClick={onDispose}
        disabled={!running && initStatus === "uninitialized"}
      >
        Dispose
      </button>
    </div>
  );
}

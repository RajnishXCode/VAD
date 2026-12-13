"use client";

import { useEffect, useState } from "react";
import { AudioControls } from "@/components/audio-controls";
import { SegmentList } from "@/components/segment-list";
import { SpeechIndicator } from "@/components/speech-indicator";
import { useSegmentPlayback } from "@/hooks/use-segment-playback";
import { useSpeechEngine } from "@/hooks/use-speech-engine";

/** Debug dashboard for the speech engine. */
export default function Home() {
  const { engine, snapshot, initialize, start, stop, dispose, clearSegments } = useSpeechEngine();
  const playback = useSegmentPlayback(engine);
  const [lastCallback, setLastCallback] = useState("None");

  // Shows that the speech-start and speech-end callbacks fire.
  useEffect(() => {
    const unsubscribeStart = engine.onSpeechStart(() => setLastCallback("speech-start"));
    const unsubscribeEnd = engine.onSpeechEnd((segment) =>
      setLastCallback(
        `speech-end: ${segment.sampleCount} samples, ${Math.round(segment.durationMs)} ms, ${segment.sampleRate} Hz`,
      ),
    );
    return () => {
      unsubscribeStart();
      unsubscribeEnd();
    };
  }, [engine]);

  // Failures are already shown through the snapshot's error field.
  const run = (action: () => Promise<void>) => () => void action().catch(() => undefined);

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-10">
      <div className="flex flex-col gap-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Real-Time Speech Engine</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Debug dashboard. Audio is processed locally in the browser and is never uploaded.
          </p>
        </div>

        <AudioControls
          initStatus={snapshot.initStatus}
          activity={snapshot.activity}
          onInitialize={run(initialize)}
          onStart={run(start)}
          onStop={run(stop)}
          onDispose={run(async () => {
            playback.stop();
            await dispose();
          })}
        />

        <SpeechIndicator snapshot={snapshot} />

        <section className="text-sm">
          <h2 className="mb-1 font-medium">Last speech callback</h2>
          <p id="last-callback">{lastCallback}</p>
        </section>

        <SegmentList
          segments={snapshot.segments}
          playingId={playback.playingId}
          onPlay={(segmentId) => void playback.play(segmentId)}
          onStopPlayback={playback.stop}
          onClear={() => {
            playback.stop();
            clearSegments();
          }}
        />
      </div>
    </main>
  );
}

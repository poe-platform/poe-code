import type { MediaBudgetTracker, MediaDocument } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function paceAudioInput(
  doc: MediaDocument, rate: number, started: number, endSeconds: number,
  budget: MediaBudgetTracker, signal?: AbortSignal, initialBurst = 0.5
): Promise<void> {
  // Walk the admitted packets in place: no audio copies or timer queues.
  try {
    budget.allocateMemory(128);
    let work = 0;
    for (const track of doc.tracks) {
      if (track.type !== "audio") continue;
      const first = Math.max(0, (track.samples[0]?.dts ?? 0) / track.timescale);
      for (const packet of track.samples) {
        signal?.throwIfAborted();
        budget.checkCpu();
        if (++work % 1024 === 0) await yieldTurn(signal);
        const pts = packet.dts / track.timescale - first;
        if (pts > endSeconds) break;
        const now = performance.now();
        // FFmpeg 7 sleeps the media-time excess for each packet (not excess/rate),
        // after allowing the configured initial burst of media time.
        const delay = (pts - initialBurst) * 1000 - (now - started) * rate;
        const deadline = now + delay;
        while (performance.now() < deadline) {
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer);
              signal?.removeEventListener("abort", abort);
              reject(signal?.reason);
            };
            const timer = setTimeout(() => {
              signal?.removeEventListener("abort", abort);
              resolve();
            }, Math.min(1000, deadline - performance.now()));
            signal?.addEventListener("abort", abort, { once: true });
            if (signal?.aborted) abort();
          });
          signal?.throwIfAborted();
          budget.checkCpu();
        }
      }
    }
  } finally {
    budget.releaseMemory(128);
  }
}

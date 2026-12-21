import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type BenchFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* bench(
  frames: Iterable<BenchFrame> | AsyncIterable<BenchFrame>, argument: string,
  budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> },
  signal?: AbortSignal
): AsyncGenerator<BenchFrame> {
  const action = argument.startsWith("action=") ? argument.slice(7) : argument || "start";
  if (!["start", "stop", "0", "1"].includes(action)) throw new Error("bench: supported action is start or stop");
  const start = action === "start" || action === "0";
  const key = "lavfi.bench.start_time";
  budget.allocateMemory(32);
  try {
    let count = 0, total = 0, maximum = 0, minimum = Infinity, work = 0, reportBytes = 0;
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (work++ % 256 === 0) await yieldTurn(signal);
      const now = Math.floor(performance.now() * 1000);
      const timestamp = frame.filterMetadata?.[key];
      if (!start && timestamp === undefined) { yield frame; continue; }
      // Only frame metadata is copied; native and RGBA pixel storage remains shared.
      budget.allocateMemory(192 + Object.keys(frame.filterMetadata ?? {}).length * 16);
      const metadata = { ...frame.filterMetadata };
      if (start) metadata[key] = String(now);
      else {
        delete metadata[key];
        const elapsed = Math.max(0, now - Number(timestamp));
        if (Number.isFinite(elapsed)) {
          total += elapsed;
          count++;
          maximum = Math.max(maximum, elapsed);
          minimum = Math.min(minimum, elapsed);
          if (diagnostics.logLevel >= 40) {
            const report = `[bench] t:${(elapsed / 1e6).toFixed(6)} avg:${(Math.floor(total / count) / 1e6).toFixed(6)} max:${(maximum / 1e6).toFixed(6)} min:${(minimum / 1e6).toFixed(6)}\n`;
            reportBytes += report.length;
            budget.checkOutputBytes(reportBytes);
            await diagnostics.write(report);
          }
        }
      }
      yield { ...frame, filterMetadata: metadata };
    }
  } finally {
    budget.releaseMemory(32);
  }
}

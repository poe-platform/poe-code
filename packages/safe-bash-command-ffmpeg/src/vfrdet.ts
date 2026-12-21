import type { MediaVideoFrame, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function* vfrdet<T extends MediaVideoFrame>(
  frames: Iterable<T> | AsyncIterable<T>, timescale: number, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<T> {
  // Timestamp analysis never reads or copies pixels; retain only seven counters.
  let previous: number | undefined;
  let delta: number | undefined;
  let minimum = Infinity, maximum = -Infinity, sum = 0, variable = 0, constant = 0;
  let work = 0;
  let failed = false;
  try {
    budget.allocateMemory(56);
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
      const pts = Math.round(frame.ptsSeconds * timescale);
      if (previous !== undefined) {
        const interval = pts - previous;
        if (delta === undefined) delta = minimum = maximum = interval;
        if (interval !== delta) {
          variable++;
          delta = interval;
          minimum = Math.min(minimum, interval);
          maximum = Math.max(maximum, interval);
          sum += interval;
        } else constant++;
      }
      previous = Number.isFinite(pts) ? pts : undefined;
      yield frame;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(56);
    if (!failed && !signal?.aborted && diagnostics.logLevel >= 32) {
      const ratio = variable + constant ? Math.fround(variable / Math.fround(variable + constant)).toFixed(6) : "-nan";
      const report = `[vfrdet] VFR:${ratio} (${variable}/${constant})` +
        (variable ? ` min: ${minimum} max: ${maximum} avg: ${Math.trunc(sum / variable)}` : "") + "\n";
      budget.checkOutputBytes(report.length);
      await diagnostics.write(report);
    }
  }
}

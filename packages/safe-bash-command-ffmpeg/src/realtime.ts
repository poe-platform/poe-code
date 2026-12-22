import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { parseHlsDuration } from "safe-bash-command-ffprobe/media";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function* realtime<T extends MediaVideoFrame>(
  frames: Iterable<T> | AsyncIterable<T>, argument: string, budget: MediaBudgetTracker,
  signal?: AbortSignal
): AsyncGenerator<T> {
  let speed = 1;
  let limit = 2;
  const options = argument ? argument.split(":") : [];
  if (argument.endsWith(":")) options.pop();
  for (const [index, option] of options.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? ["limit", "speed"][index] : option.slice(0, separator);
    const value = separator < 0 ? option : option.slice(separator + 1);
    if (key === "speed") {
      speed = Number(value);
      if (!value || !Number.isFinite(speed) || speed < 2.2250738585072014e-308) throw new Error("realtime: invalid speed");
    } else if (key === "limit") {
      limit = parseHlsDuration(value);
      if (!Number.isFinite(limit) || limit < 0) throw new Error("realtime: invalid limit");
    } else throw new Error(`realtime: unsupported option ${key}`);
  }

  // Retain only pacing state and one timer, never copies or a queue of frames.
  let origin: number | undefined;
  let work = 0;
  try {
    budget.allocateMemory(128);
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
      const pts = frame.ptsSeconds * 1000 / speed;
      const now = Date.now();
      origin ??= now - pts;
      const delay = pts + origin - now;
      if (!Number.isFinite(delay) || Math.abs(delay) > limit * 1000 / speed) {
        origin = now - pts;
      } else if (delay > 0) {
        const deadline = now + delay;
        while (Date.now() < deadline) {
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer);
              signal?.removeEventListener("abort", abort);
              reject(signal?.reason);
            };
            const timer = setTimeout(() => {
              signal?.removeEventListener("abort", abort);
              resolve();
            }, Math.min(1000, deadline - Date.now()));
            signal?.addEventListener("abort", abort, { once: true });
            if (signal?.aborted) abort();
          });
          signal?.throwIfAborted();
          budget.checkCpu();
        }
      }
      yield frame;
    }
  } finally {
    budget.releaseMemory(128);
  }
}

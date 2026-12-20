import type { MediaBudgetTracker, MediaProbeSource } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Pictures, cue sheets and ID3 prefixes still need the complete media probe. */
export async function canProbeFlacAudio(source: MediaProbeSource, signal: AbortSignal, budget: MediaBudgetTracker): Promise<boolean> {
  if (source.size < 42) return false;
  const signature = await source.read(0, 4);
  signal.throwIfAborted();
  if (signature[0] !== 102 || signature[1] !== 76 || signature[2] !== 97 || signature[3] !== 67) return false;
  let blocks = 0;
  for (let offset = 4; offset + 4 <= source.size;) {
    signal.throwIfAborted(); budget.checkCpu();
    const header = await source.read(offset, 4);
    signal.throwIfAborted();
    const type = header[0]! & 127, length = header[1]! * 65536 + header[2]! * 256 + header[3]!;
    if (type === 5 || type === 6 || length > source.size - offset - 4) return false;
    if (header[0]! & 128) return true;
    offset += 4 + length;
    if (++blocks % 256 === 0) await yieldTurn(signal);
  }
  return false;
}

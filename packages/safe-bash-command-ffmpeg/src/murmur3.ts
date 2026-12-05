import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { RustHash } from "safe-bash-checksum-engine";

export function murmur3(chunks: Iterable<Uint8Array>, budget: MediaBudgetTracker): Uint8Array {
  const hash = new RustHash("murmur3");
  try {
    for (const bytes of chunks) {
      budget.checkCpu();
      for (let offset = 0; offset < bytes.length; offset += 4096) {
        budget.checkCpu();
        hash.update(bytes.subarray(offset, offset + 4096));
      }
    }
    return hash.digest();
  } finally { hash.destroy(); }
}

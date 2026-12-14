import { PdfError } from "./errors.js";

/** Shared live-byte admission. Owners reserve before allocating and release
 * when their buffers retire; this does not measure process RSS or GC timing. */
export class PdfMemoryBudget {
  private live = 0;
  get liveBytes(): number { return this.live; }

  constructor(readonly maxMemoryBytes = Infinity, private readonly parent?: Pick<PdfMemoryBudget, "reserve">) {
    if (maxMemoryBytes !== Infinity && (!Number.isSafeInteger(maxMemoryBytes) || maxMemoryBytes < 0)) {
      throw new RangeError("maxMemoryBytes must be a nonnegative safe integer or Infinity");
    }
  }

  reserve(bytes: number): () => void {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError("Invalid PDF memory reservation");
    if (bytes > Math.min(this.maxMemoryBytes, Number.MAX_SAFE_INTEGER) - this.live) {
      throw new PdfError("E_LIMIT", "PDF working-memory byte limit exceeded");
    }
    const releaseParent = this.parent?.reserve(bytes);
    this.live += bytes;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.live -= bytes;
      releaseParent?.();
    };
  }
}

/** Conservative arena for parser trees whose callers may keep earlier values.
 * Small allocations share 4 KiB admissions; the owner retires the whole arena. */
export class PdfMemoryArena {
  private available = 0;
  private readonly releases: Array<() => void> = [];
  constructor(private readonly budget?: PdfMemoryBudget) {}
  retain(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError("Invalid PDF memory reservation");
    if (!this.budget) return;
    if (bytes > this.available) {
      const capacity = Math.max(4096, bytes - this.available);
      // Include the reservation and its bookkeeping in the admitted capacity.
      const release = this.budget.reserve(capacity + 128);
      this.releases.push(release);
      this.available += capacity;
    }
    this.available -= bytes;
  }
  close(): void {
    for (const release of this.releases) release();
    this.releases.length = 0;
    this.available = 0;
  }
}

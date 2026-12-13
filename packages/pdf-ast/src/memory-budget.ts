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

import type { CommandContext } from "safe-bash-contracts";

/** Owns codec backing storage, including overlapping buffers during fallback growth. */
export class CodecMemory {
  #releases: (() => void)[] = [];

  constructor(private readonly budget?: CommandContext["memoryBudget"]) {}

  admit(bytes: number): () => void {
    const release = this.budget?.reserve(bytes);
    if (release) this.#releases.push(release);
    return () => {
      if (!release) return;
      const index = this.#releases.indexOf(release);
      if (index !== -1) { this.#releases.splice(index, 1); release(); }
    };
  }

  create(bytes: number, pages: boolean): { readonly buffer: ArrayBuffer; grow(pages: number): number } {
    const release = this.budget?.reserve(bytes);
    try {
      let memory: WebAssembly.Memory | undefined;
      if (pages && typeof WebAssembly === "object" && typeof WebAssembly.Memory === "function") {
        try { memory = new WebAssembly.Memory({ initial: bytes / 65536 }); }
        catch { /* Hosts may deny page-backed storage; retain the ArrayBuffer path. */ }
      }
      let buffer = memory?.buffer ?? new ArrayBuffer(bytes);
      if (release) this.#releases.push(release);
      const grow = memory?.grow.bind(memory);
      const storage = memory ?? { get buffer() { return buffer; } };
      Object.defineProperty(storage, "grow", { value: (pages: number): number => {
        const previous = buffer.byteLength / 65536;
        const next = previous + pages;
        if (pages <= 0 || next >= 65536) return -1;
        // ArrayBuffer growth temporarily retains both the old and new storage.
        const admitted = this.budget?.reserve((grow ? pages : next) * 65536);
        try {
          if (grow) {
            grow(pages);
            buffer = memory!.buffer;
          } else {
            const replacement = new ArrayBuffer(next * 65536);
            new Uint8Array(replacement).set(new Uint8Array(buffer));
            buffer = replacement;
            this.close();
          }
          if (admitted) this.#releases.push(admitted);
          return previous;
        } catch {
          admitted?.();
          return -1;
        }
      } });
      return storage as { readonly buffer: ArrayBuffer; grow(pages: number): number };
    } catch (error) {
      release?.();
      throw error;
    }
  }

  close(): void {
    for (const release of this.#releases.splice(0)) release();
  }
}

import type { PcmAudio } from "@poe-code/audio-ast";
import type { CommandContext } from "safe-bash-contracts";

/** Invocation-owned storage. Views keep their entire backing allocation alive. */
export class AudioMemory {
  private readonly allocations = new Map<() => void, readonly ArrayBufferLike[] | undefined>();

  constructor(private readonly budget?: CommandContext["memoryBudget"]) {}

  reserve(bytes: number): () => void {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Invalid audio memory size");
    if (!bytes || !this.budget) return () => {};
    const parentRelease = this.budget.reserve(bytes);
    const release = () => {
      if (this.allocations.delete(release)) parentRelease();
    };
    this.allocations.set(release, undefined);
    return release;
  }

  allocate<T extends ArrayBufferView | PcmAudio>(bytes: number, create: () => T): T {
    const release = this.reserve(bytes);
    try {
      const value = create();
      // Use the owned release, so allocation failure and final cleanup cannot
      // release the same reservation twice.
      if (bytes && this.budget) {
        const buffers = "channels" in value ? value.channels.map(channel => channel.buffer) : [value.buffer];
        this.allocations.set(release, buffers);
      }
      return value;
    } catch (error) {
      release();
      throw error;
    }
  }

  free(views: readonly ArrayBufferView[]): void {
    const buffers = new Set(views.map(view => view.buffer));
    for (const [release, owned] of this.allocations)
      if (owned?.some(buffer => buffers.has(buffer))) release();
  }

  retain(views: readonly ArrayBufferView[]): void {
    const buffers = new Set(views.map(view => view.buffer));
    for (const [release, owned] of this.allocations)
      if (owned && !owned.some(buffer => buffers.has(buffer))) {
        release();
      }
  }

  release(): void {
    for (const release of [...this.allocations.keys()]) {
      release();
    }
  }
}

import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { readBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";

/** Invocation-owned copies; filesystem storage and incoming stdin are borrowed. */
export class SvgMemory {
  private readonly releases = new Set<() => void>();
  private refused = false;
  private reason: unknown;

  constructor(private readonly owner: CommandContext["memoryBudget"]) {}

  reserve(bytes: number): () => void {
    if (!bytes || !this.owner) return () => {};
    let release: () => void;
    try { release = this.owner.reserve(bytes); }
    catch (error) { this.refused = true; this.reason = error; throw error; }
    const retire = () => { if (this.releases.delete(retire)) release(); };
    this.releases.add(retire);
    return retire;
  }

  throwIfRefused(): void { if (this.refused) throw this.reason; }

  close(): void { for (const release of this.releases) release(); }

  async read(context: CommandContext, input: string | undefined, maxBytes: number, signal: AbortSignal): Promise<string> {
    const scratch = new SvgMemory(this);
    try {
      // The filesystem read result and streaming helper's copy overlap. Stdin
      // chunks belong to the caller; only our decoded strings are charged here.
      if (input !== undefined) scratch.reserve(2 * 65536);
      const source = input === undefined ? readBytes(context.stdin, signal)
        : readFuseFileStream(context.fs, resolvePath(context.cwd, input), { signal, maxBytes, chunkSize: 65536 });
      const decoder = new TextDecoder();
      const parts: string[] = [];
      let length = 0;
      for await (const chunk of source) {
        scratch.reserve(chunk.byteLength * 2 + 128);
        const text = decoder.decode(chunk, { stream: true });
        parts.push(text); length += text.length;
      }
      scratch.reserve(128);
      const end = decoder.decode();
      parts.push(end); length += end.length;
      this.reserve(length * 2);
      return parts.join("");
    } finally { scratch.close(); }
  }
}

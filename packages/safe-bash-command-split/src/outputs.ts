import { FsError, type ByteSink, type ByteSource, type CommandContext, type FuseEntry } from "safe-bash-contracts";
import { resolveFusePath, resolveFusePublicationTarget, type FusePublicationTarget } from "@poe-code/safe-fs/runtime-core";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { quoteShellOperand } from "safe-bash-contracts/escaping";
import { pathOf } from "safe-bash-io-engine/internal";
import { Budget } from "./io.js";

export class Outputs {
  private input: FuseEntry | undefined;
  private readonly published: FuseEntry[] = [];
  constructor(private readonly context: CommandContext, private readonly budget: Budget) {}

  async prepareInput(name: string): Promise<FuseEntry | undefined> {
    if (name === "-") return undefined;
    const entry = await resolveFusePath(this.context.fs, pathOf(this.context, name), { signal: this.budget.signal });
    if (entry.attr.type === "directory") throw new FsError("EISDIR");
    if (entry.attr.type !== "file") throw new FsError("ENOTSUP", { message: "input is not a regular file" });
    return this.input = entry;
  }

  async prepare(name: string): Promise<FusePublicationTarget> {
    await this.budget.step();
    const target = await resolveFusePublicationTarget(this.context.fs, pathOf(this.context, name), { signal: this.budget.signal });
    const entry = target.entry;
    if (!entry) return target;
    if (entry.attr.type === "directory") throw new FsError("EISDIR");
    if (entry.attr.type !== "file") throw new FsError("ENOTSUP", { message: "output is not a regular file" });
    if (entry.ino === this.input?.ino) throw new PublicDiagnostic(`${quoteShellOperand(name)} would overwrite input; aborting`);
    if (this.published.some(previous => previous.ino === entry.ino)) throw new FsError("EINVAL", { message: "output aliases an earlier output; aborting" });
    return target;
  }

  async open(target: FusePublicationTarget): Promise<ByteSink & { close(): Promise<void> }> {
    const { fs } = this.context;
    const signal = this.budget.signal;
    if (!fs.write || !fs.create || !fs.setattr) throw new FsError("ENOTSUP");
    let entry: FuseEntry;
    let fh;
    if (target.entry) {
      entry = target.entry;
      fh = await fs.open(entry.ino, { access: "write", signal });
    } else {
      const created = await fs.create(target.parent, target.name, { flag: "wx", access: "write", signal });
      entry = created;
      fh = created.fh;
    }
    try {
      signal.throwIfAborted();
      if (target.entry) await fs.setattr(entry.ino, { size: 0n }, fh, { signal });
    } catch (error) {
      await fs.release(entry.ino, fh);
      throw error;
    }
    this.published.push(entry);
    let position = 0n;
    return {
      write: chunk => writeFileOutput(this.context, chunk, async bytes => {
        for (let offset = 0; offset < bytes.length;) {
          signal.throwIfAborted();
          const count = await fs.write!(entry.ino, fh, position, bytes.subarray(offset, offset + 65536), { signal });
          if (!Number.isSafeInteger(count) || count <= 0 || count > Math.min(65536, bytes.length - offset)) throw new FsError("EIO");
          offset += count; position += BigInt(count);
        }
      }),
      async close() {
        try { await fs.flush?.(entry.ino, fh, { signal }); }
        finally { await fs.release(entry.ino, fh); }
      },
    };
  }

  async write(target: FusePublicationTarget, source: ByteSource): Promise<void> {
    const destination = await this.open(target);
    try {
      for await (const chunk of source) await destination.write(chunk);
    } finally { await destination.close(); }
  }
}

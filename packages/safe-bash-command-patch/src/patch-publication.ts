import { scopeFuseFileSystem, resolveFusePath, type FuseEntry, type FuseAncestorBinding } from "@poe-code/safe-fs/runtime-core";
import { basename, dirname, FsError, isFsError, type ByteSource, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { host, ToolError } from "safe-bash-diff-engine/shared";
import { targetBytes } from "./stored-target.js";

/** Retain each parent directory; publication never reopens a captured pathname. */
export class PatchPublication {
  private readonly directories = new Map<string, FuseEntry>();
  private readonly context: CommandContext;

  constructor(context: CommandContext) {
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    this.context = { ...context, fs };
    context.registerCleanup?.(() => fs.destroy());
  }

  close(): Promise<void> { return this.context.fs.destroy(); }

  async capture(path: string, _prune: readonly string[] = []): Promise<FuseAncestorBinding[]> {
    const fs = this.context.fs;
    const paths: string[] = [];
    for (let parent = dirname(path);; parent = dirname(parent)) {
      paths.unshift(parent);
      if (parent === "/") break;
    }
    for (const path of paths) {
      if (this.directories.has(path)) continue;
      let entry;
      try {
        entry = path === "/" ? await resolveFusePath(fs, "/", { signal: this.context.signal })
          : await fs.lookup(this.directories.get(dirname(path))!.ino, new TextEncoder().encode(basename(path)), { signal: this.context.signal });
      } catch (error) { this.context.signal.throwIfAborted(); if (isFsError(error, "ENOENT")) break; throw error; }
      if (entry.attr.type !== "directory") throw new ToolError(`unsafe patch parent: ${path}`);
      this.directories.set(path, entry);
    }
    const parent = paths.findLast(path => this.directories.has(path))!;
    await fs.access(this.directories.get(parent)!.ino, 3, { signal: this.context.signal });
    if (this.directories.get(parent)!.attr.atomicPublication === false) throw new ToolError("filesystem does not support conditional patch publication");
    return paths.filter(path => path !== "/" && this.directories.has(path)).map(path => ({
      parent: this.directories.get(dirname(path))!.ino, name: new TextEncoder().encode(basename(path)), ino: this.directories.get(path)!.ino,
    }));
  }

  async mkdir(path: string): Promise<void> {
    const ancestors = await this.capture(path);
    const fs = this.context.fs;
    const parent = this.directories.get(dirname(path));
    if (!parent) throw new ToolError(`patch parent does not exist: ${dirname(path)}`);
    if (!fs.mkdir) throw new FsError("ENOTSUP", { syscall: "mkdir", path });
    const entry = await fs.mkdir(parent.ino, new TextEncoder().encode(basename(path)), 0o777, { ancestors, signal: this.context.signal });
    this.directories.set(path, entry);
  }

  async write(path: string, source: ByteSource | string, destination: FuseStat | undefined, mode?: number, mtimeMs?: number): Promise<void> {
    const ancestors = await this.capture(path);
    const fs = this.context.fs;
    const parent = this.directories.get(dirname(path));
    if (!parent) throw new ToolError(`patch parent does not exist: ${dirname(path)}`);
    if (!fs.publish || destination && destination.revision === undefined) throw new ToolError("filesystem does not support conditional patch publication");
    const timestamp = mtimeMs === undefined ? undefined : BigInt(Math.trunc(mtimeMs * 1000000));
    await host(this.context, () => fs.publish!(parent.ino, new TextEncoder().encode(basename(path)),
      typeof source === "string" ? targetBytes(source) : source, {
        expected: destination?.revision ?? null, ancestors, ...(mode === undefined ? {} : { mode }),
        ...(timestamp === undefined ? {} : { atimeNs: timestamp, mtimeNs: timestamp }), signal: this.context.signal,
      }));

  }

  async remove(path: string, expected: FuseStat): Promise<void> {
    const ancestors = await this.capture(path);
    const fs = this.context.fs;
    const parent = this.directories.get(dirname(path));
    if (!parent || !fs.unlink || expected.revision === undefined) throw new ToolError(`conditional patch removal unavailable: ${path}`);
    await host(this.context, () => fs.unlink!(parent.ino, new TextEncoder().encode(basename(path)), { expected: expected.revision!, ancestors, signal: this.context.signal }));
  }

  async prune(path: string): Promise<void> {
    const ancestors = await this.capture(path);
    const fs = this.context.fs;
    const parent = this.directories.get(dirname(path));
    const directory = this.directories.get(path);
    if (!parent || !directory || !fs.rmdir) throw new ToolError(`patch directory pruning was not admitted: ${path}`);
    const current = await fs.getattr(directory.ino, undefined, { signal: this.context.signal });
    if (current.revision === undefined) throw new ToolError(`conditional directory pruning unavailable: ${path}`);
    await host(this.context, () => fs.rmdir!(parent.ino, new TextEncoder().encode(basename(path)), { expected: current.revision!, ancestors, signal: this.context.signal }));
    this.directories.delete(path);
  }
}

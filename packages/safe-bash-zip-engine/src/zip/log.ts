import { realpathFusePath, type FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
import { dirname,writeBytes,type ByteSink,type FuseEntry } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { concatBytes,decodeBytes,encodeBytes,indexOfBytes } from "safe-bash-io-engine/byte-encoding";
import { checkPath,vfsPath } from "safe-bash-io-engine/commands/archive/internal";
import { ZipFailure } from "./options.js";
import type { ZipScope } from "./safety.js";

/** Persistent log bytes are intentional effects, never invocation scratch files. */
export class ZipLog {
  failed = false;
  password: Uint8Array | undefined;
  private path = "";
  private parent: FuseEntry | undefined;
  private expected: FuseEntry | undefined;
  private bytes = 0;
  private handle: FuseFileHandle | undefined;
  private acquiring: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private turn = Promise.resolve();
  private append = false;
  started = false;
  private readonly pending: Uint8Array[] = [];
  constructor(private readonly scope: ZipScope, private readonly info: boolean) {
    scope.retain(() => this.close());
  }
  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      await this.acquiring?.catch(() => {});
      await this.turn;
      if (this.handle !== undefined && this.expected) await this.scope.context.fs.release(this.expected.ino, this.handle);
    });
  }
  async open(name: string, append: boolean, protectedNames: readonly string[]): Promise<void> {
    const { context, limits } = this.scope;
    try {
      const path = vfsPath(context.cwd, name);
      checkPath(path, limits);
      const parent = await this.scope.operation(() => realpathFusePath(context.fs, dirname(path), { signal: context.signal }));
      this.path = `${parent === "/" ? "" : parent}/${path.slice(path.lastIndexOf("/") + 1)}`;
      this.parent = await this.scope.stat(parent);
      this.expected = await this.scope.stat(this.path);
      if (!this.parent || this.parent.attr.type !== "directory"
        || this.expected && (this.expected.attr.type !== "file" || this.expected.attr.nlink !== 1n)) throw new Error("unsafe log identity");
      await this.protect(protectedNames);
      if (!context.fs.write || !context.fs.setattr || !context.fs.create) throw new Error("retained log writes unavailable");
      this.bytes = append ? Number(this.expected?.attr.size ?? 0n) : 0;
      if (!Number.isSafeInteger(this.bytes) || this.bytes < 0 || this.bytes > limits.maxTextBytes) throw new Error("log byte limit");
      this.append = append;
      // Reserve a new destination, but preserve existing bytes until selection
      // has ruled out aliases reached through recursive patterns.
      await (this.acquiring = this.scope.operation(async () => {
        if (!this.expected) {
          const created = await context.fs.create!(this.parent!.ino, new TextEncoder().encode(this.path.slice(this.path.lastIndexOf("/") + 1)), { flag: "wx", mode: 0o600, signal: context.signal });
          this.expected = created;
          this.handle = created.fh;
          // The scope's retained path reference owns the lookup separately.
          const retained = await this.scope.stat(this.path);
          await context.fs.forget(created.ino, 1);
          if (!retained || retained.ino !== created.ino) throw new Error("log changed during creation");
        } else this.handle = await context.fs.open(this.expected.ino, { access: "write", signal: context.signal });
      }));
    } catch {
      context.signal.throwIfAborted();
      this.failed = true;
      throw new ZipFailure(16, "Invalid command arguments", "ZIP log path is unavailable or unsafe");
    }
  }
  async protect(names: readonly string[]): Promise<void> {
    const { context } = this.scope;
    try {
      for (const name of names) {
        if (name === "-") continue;
        const path = vfsPath(context.cwd, name);
        const stat = await this.scope.stat(path);
        try {
        if (this.path === path || this.expected && stat && this.expected.ino === stat.ino) throw new Error("log alias");
        if (stat?.attr.type === "directory") {
          const canonical = await this.scope.operation(() => realpathFusePath(context.fs, path, { signal: context.signal }));
          if (this.path.startsWith(`${canonical === "/" ? "" : canonical}/`)) throw new Error("log within selected directory");
        }
        } finally { if (stat) await this.scope.forget(stat); }
      }
    } catch {
      context.signal.throwIfAborted();
      this.failed = true;
      throw new ZipFailure(16, "Invalid command arguments", "ZIP log path is unavailable or unsafe");
    }
  }
  async start(): Promise<void> {
    if (this.started || this.failed) return;
    const { context } = this.scope;
    try {
      if (this.closing || !this.expected || this.handle === undefined) throw new Error("log is closed");
      const revision = this.expected.attr.revision;
      if (!revision) throw new Error("log revision unavailable");
      const current = await this.scope.stat(this.path);
      try {
        if (!current || current.ino !== this.expected.ino) throw new Error("log changed before writing");
        await this.scope.operation(() => context.fs.getattr(this.expected!.ino, this.handle, { signal: context.signal, expected: revision }));
      }
      finally { if (current) await this.scope.forget(current); }
      if (!this.append) await this.scope.operation(() => context.fs.setattr!(this.expected!.ino, { size: 0n }, this.handle, { signal: context.signal, expected: revision }));
    } catch {
      context.signal.throwIfAborted();
      this.failed = true;
      throw new ZipFailure(16, "Invalid command arguments", "ZIP log path is unavailable or unsafe");
    }
    try {
      for (const bytes of this.pending) await this.write(bytes);
      this.pending.length = 0;
      this.started = true;
    } catch {
      context.signal.throwIfAborted();
      this.failed = true;
      throw new ZipFailure(11, "Error writing to a file", "ZIP log write failed or exceeded its byte limit");
    }
  }
  private async write(bytes: Uint8Array): Promise<void> {
    const { context } = this.scope;
    if (this.closing) throw new Error("log is closed");
    const writing = this.turn.then(() => writeFileOutput(context, bytes, data => this.scope.operation(async () => {
      if (!this.expected || this.handle === undefined || !context.fs.append) throw new Error("log append unavailable");
      for (let offset = 0; offset < data.length;) {
        const chunk = data.subarray(offset, offset + this.scope.limits.chunkSize);
        const receipt = await context.fs.append(this.expected.ino, this.handle, chunk, { signal: context.signal });
        if (!Number.isSafeInteger(receipt.count) || receipt.count <= 0 || receipt.count > chunk.length) throw new Error("invalid log append");
        offset += receipt.count;
      }
    })));
    this.turn = writing.then(() => {}, () => {});
    await writing;
  }
  sink(destination: ByteSink, quiet = false): ByteSink {
    const { context, limits } = this.scope;
    return { write: async chunk => {
      if (!this.failed && (this.info || decodeBytes(encodeBytes(chunk)).includes("warning:") || decodeBytes(encodeBytes(chunk)).includes("error:") || destination === context.stderr)) {
        try {
          const input = encodeBytes(chunk);
          const secret = this.password;
          const fragments: Uint8Array[] = [];
          let start = 0;
          let size = 0;
          if (secret?.length) {
            for (;;) {
              const offset = indexOfBytes(input, secret, start);
              if (offset < 0) break;
              size += offset - start + 10;
              if (size > limits.maxTextBytes - this.bytes) throw new Error("log byte limit");
              fragments.push(input.subarray(start, offset), encodeBytes("[redacted]"));
              start = offset + secret.length;
            }
          }
          size += input.length - start;
          if (size > limits.maxTextBytes - this.bytes) throw new Error("log byte limit");
          fragments.push(input.subarray(start));
          const redacted = fragments.length === 1 ? input : concatBytes(fragments, size);
          if (redacted.length > limits.maxTextBytes - this.bytes) throw new Error("log byte limit");
          if (this.started) await this.write(redacted);
          else this.pending.push(Uint8Array.from(redacted));
          this.bytes += redacted.length;
        } catch {
          context.signal.throwIfAborted();
          this.failed = true;
          throw new ZipFailure(11, "Error writing to a file", "ZIP log write failed or exceeded its byte limit");
        }
      }
      const message = decodeBytes(encodeBytes(chunk));
      if (!quiet || message.includes("zip error:") || message.startsWith("zip:")) await writeBytes(destination, chunk, context.signal);
    } };
  }
}

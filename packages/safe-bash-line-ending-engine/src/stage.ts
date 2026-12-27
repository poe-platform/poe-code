import { FsError } from "safe-bash-contracts";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { resolvePath, resolveFusePath, resolveFusePublicationTarget, isFsError, type ResolvedFusePath, type FusePublicationTarget, type FuseCreatedEntry, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { LineEndingError, missing, type ConversionOptions } from "./internal.js";
import { Lifecycle } from "./io.js";

const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!;

function wholeSecond(timestamp: bigint): bigint {
  const remainder = timestamp % 1_000_000_000n;
  // stat seconds floor negative fractions; BigInt division truncates toward zero.
  return timestamp - remainder - (remainder < 0n ? 1_000_000_000n : 0n);
}

export class Files {
  private readonly entries: ResolvedFusePath[] = [];
  constructor(readonly life: Lifecycle) {
    life.cleanup(async () => {
      const failures: unknown[] = [];
      for (const entry of this.entries.splice(0)) { try { await entry.forget(); } catch (error) { failures.push(error); } }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "line-ending lookup cleanup failed");
    });
  }
  async stat(path: string, followFinal = false): Promise<ResolvedFusePath | undefined> {
    try { return await this.life.operation(async () => {
      const entry = await resolveFusePath(this.life.budget.context.fs, path, { signal: this.life.budget.signal, followFinal, pathLimits: { maxPathBytes: this.life.budget.limits.maxPathBytes, maxPathComponents: this.life.budget.limits.maxDepth } });
      this.entries.push(entry);
      return entry;
    }); }
    catch (error) { this.life.assertOpen(); if (missing(error)) return undefined; throw error; }
  }
  path(name: string): string {
    const path = resolvePath(this.life.budget.context.cwd, name);
    this.life.budget.check(path.length * 3, this.life.budget.limits.maxPathBytes, "path bytes");
    this.life.budget.check(path.split("/").length - 1, this.life.budget.limits.maxDepth, "path depth");
    return path;
  }
}

export class Stage {
  private target: FusePublicationTarget | undefined;
  private file: FuseCreatedEntry | undefined;
  private position = 0n;
  private closing: Promise<void> | undefined;
  constructor(readonly files: Files, readonly path: string, readonly expected: ResolvedFusePath | undefined) {
    files.life.cleanup(() => this.cleanup());
  }
  cleanup(): Promise<void> {
    return this.closing ??= (async () => {
      const fs = this.files.life.budget.context.fs;
      const failures: unknown[] = [];
      if (this.file) {
        try { await fs.release(this.file.ino, this.file.fh); } catch (error) { failures.push(error); }
        try { await fs.forget(this.file.ino, 1); } catch (error) { failures.push(error); }
        this.file = undefined;
      }
      try { await this.target?.forget(); } catch (error) { failures.push(error); }
      this.target = undefined;
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "line-ending staging cleanup failed");
    })();
  }
  async open(followFinal: boolean): Promise<void> {
    const { life } = this.files;
    const { context: { fs }, signal } = life.budget;
    if (!fs.createAnonymous || !fs.write || !fs.publish) throw new LineEndingError("file conversion requires anonymous staging and atomic publication");
    await life.operation(async () => {
      this.target = await resolveFusePublicationTarget(fs, this.path, { signal, followFinal, pathLimits: { maxPathBytes: life.budget.limits.maxPathBytes, maxPathComponents: life.budget.limits.maxDepth } });
      const current = this.target.entry;
      if (current) {
        if (!this.expected) throw new LineEndingError("destination changed before publication");
        if (!this.expected.attr.revision) throw new FsError("ENOTSUP");
        try {
          const getattr = fs.getattr;
          life.assertOpen();
          await getattr.call(fs, current.ino, undefined, { signal, expected: this.expected.attr.revision });
        }
        catch (error) {
          signal.throwIfAborted();
          if (isFsError(error, "EAGAIN")) throw new LineEndingError("destination changed before publication");
          throw error;
        }
      } else if (this.expected) throw new LineEndingError("destination changed before publication");
      const create = fs.createAnonymous!;
      life.assertOpen();
      this.file = await Reflect.apply(create, fs, [this.target.parent, 0o600, { signal }]);
    });
  }
  async append(bytes: Uint8Array): Promise<void> {
    const { life } = this.files;
    const { context, signal } = life.budget;
    await life.operation(() => writeFileOutput(context, bytes, async chunk => {
      for (let offset = 0; offset < chunk.length;) {
        life.assertOpen();
        const write = context.fs.write!;
        life.assertOpen();
        const written = await Reflect.apply(write, context.fs, [this.file!.ino, this.file!.fh, this.position, chunk.subarray(offset), { signal }]);
        if (!Number.isSafeInteger(written) || written <= 0 || written > chunk.length - offset) throw new FsError("EIO");
        offset += written; this.position += BigInt(written);
      }
    }));
  }
  async publish(input: FuseStat, options: ConversionOptions): Promise<void> {
    const { life } = this.files;
    const { context: { fs }, signal, limits } = life.budget;
    if (input.mode === undefined || options.keepDate && (input.atimeNs === undefined || input.mtimeNs === undefined)) throw new LineEndingError("input metadata is unavailable");
    const mask: unknown = options.newFile ? Reflect.get(fs, creationUmask) : 0;
    life.assertOpen();
    const mode = (input.mode & 0o777) & ~(typeof mask === "number" ? mask : 0o022);
    const staging = this.file!;
    const target = this.target!;
    if (!options.newFile && !options.allowChown && (input.uid !== staging.attr.uid || input.gid !== staging.attr.gid)) throw new LineEndingError("filesystem cannot preserve input user/group ownership");
    await life.operation(async () => {
      const source = (async function* () {
        for (let position = 0n;;) {
          { const step = life.budget.step(); if (step) await step; }
          life.assertOpen();
          const read = fs.read;
          life.assertOpen();
          const maximum = Math.min(65536, limits.chunkSize === Infinity ? 16_384 : limits.chunkSize, life.budget.remainingBufferedBytes);
          life.budget.check(1, maximum, "buffered bytes");
          const bytes = await read.call(fs, staging.ino, staging.fh, position, maximum, { signal });
          life.assertOpen();
          if (!(bytes instanceof Uint8Array)) throw new FsError("EIO");
          const length = byteLength.call(bytes) as number;
          if (length > maximum) throw new FsError("EIO");
          if (!length) return;
          { const step = life.budget.step(length); if (step) await step; }
          life.assertOpen();
          position += BigInt(length);
          const release = life.budget.reserve(length);
          try { yield new Uint8Array(bytes); }
          finally { release(); }
        }
      })();
      try {
        const publish = fs.publish!;
        life.assertOpen();
        const published = await publish.call(fs, target.parent, target.name, source, {
          signal, ancestors: target.ancestors, expected: this.expected?.attr.revision ?? null,
          mode,
          ...(options.keepDate ? { atimeNs: wholeSecond(input.atimeNs!), mtimeNs: wholeSecond(input.mtimeNs!) } : {}),
        });
        await fs.forget(published.ino, 1);
      } finally { await source.return(); }
    });
  }
}

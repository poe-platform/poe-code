import { BytePath } from "@poe-code/safe-fs/contracts";
import { resolveFusePath, resolveFusePublicationTarget, type ResolvedFusePath, type FusePublicationTarget, type FuseCreatedEntry, type FuseEntry, type FuseTreeCleanup } from "@poe-code/safe-fs/runtime-core";
import { FsError, dirname, resolvePath, subscribeAbort, type ByteSource } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { Budget, CsplitError, fsDetail, missing, bytes, raw } from "./internal.js";
import type { Options } from "./options.js";

const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!;

const retainedLineUnits = 128;
const retainedOutputUnits = 256;
const outputBufferBytes = 65_536;

// Stdin is producer-owned: cancellation can stop waiting for next(), while
// filesystem operations must settle before their acquired resources are released.
async function readStdin(iterator: AsyncIterator<Uint8Array>, signal: AbortSignal): Promise<IteratorResult<Uint8Array>> {
  let unsubscribe: (() => void) | undefined;
  try {
    return await new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
      unsubscribe = subscribeAbort(signal, () => reject(signal.reason));
      Promise.resolve(iterator.next()).then(resolve, reject);
    });
  } finally { unsubscribe?.(); }
}

export class Lifecycle {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly cleanups = new Set<() => Promise<void>>();
  private closing: Promise<void> | undefined;
  constructor(readonly budget: Budget) { budget.context.registerCleanup?.(() => this.close()); }
  cleanup(action: () => Promise<void>): () => Promise<void> {
    this.assertOpen();
    const owned = async () => { try { await action(); } finally { this.cleanups.delete(owned); } };
    this.cleanups.add(owned);
    return owned;
  }
  assertOpen(): void {
    this.budget.context.signal.throwIfAborted();
    if (this.closing) throw new CsplitError("command is closed");
  }
  async operation<Value>(action: () => Promise<Value>): Promise<Value> {
    this.assertOpen();
    this.budget.charge();
    const pending = Promise.resolve().then(() => { this.assertOpen(); return action(); });
    this.pending.add(pending);
    try { const value = await pending; this.assertOpen(); return value; }
    finally { this.pending.delete(pending); }
  }
  close(): Promise<void> {
    return this.closing ??= (async () => {
      while (this.pending.size) await Promise.allSettled([...this.pending]);
      const failures: unknown[] = [];
      for (const cleanup of this.cleanups) {
        try { await cleanup(); }
        catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "csplit cleanup failed");
    })();
  }
}

export class Lines {
  private readonly chunkAllocation = {};
  private readonly lines = new Map<number, Uint8Array>();
  private lineCount = 0;
  private bufferedBytes = 0;
  private partial: Uint8Array[] = [];
  private partialBytes = 0;
  private total = 0;
  private emptyChunks = 0;
  private iterator: AsyncIterator<Uint8Array> | undefined;
  private ended = false;
  private path: string | undefined;
  identity: ResolvedFusePath | undefined;
  constructor(readonly lifecycle: Lifecycle) {
    lifecycle.cleanup(async () => {
      try { if (!this.ended) await this.iterator?.return?.(); }
      finally {
        try { await this.identity?.forget(); }
        finally {
          this.lines.clear(); this.partial = []; this.partialBytes = 0; this.bufferedBytes = 0;
          lifecycle.budget.reserveBuffered(this, 0);
          lifecycle.budget.reserveBuffered(this.chunkAllocation, 0);
        }
      }
    });
  }
  private reserve(extraBytes = 0, extraEntries = 0): void {
    this.lifecycle.budget.reserveBuffered(this, this.bufferedBytes + extraBytes + (this.lines.size + this.partial.length + extraEntries) * retainedLineUnits);
  }
  release(number: number): void {
    const line = this.lines.get(number);
    if (!line) return;
    this.lines.delete(number);
    this.bufferedBytes -= line.length;
    this.reserve();
  }
  async open(name: string): Promise<void> {
    if (name === "-") return;
    const { context, limits } = this.lifecycle.budget;
    this.lifecycle.budget.check(name.length, limits.maxPathBytes, "input path bytes");
    this.path = resolvePath(raw(new TextEncoder().encode(context.cwd)), name);
    await this.lifecycle.operation(async () => { this.identity = await resolveFusePath(context.fs, new BytePath(bytes(this.path!)), { signal: context.signal }); });
    if (this.identity!.attr.type !== "file") throw new CsplitError("read error: Is a directory");
  }
  assertOutput(path: string, existing: FuseEntry | undefined): void {
    if (path === this.path || existing && this.identity && existing.ino === this.identity.ino) throw new CsplitError("output would overwrite the input file");
    if (existing && !this.identity && this.lifecycle.budget.context.stdinInput?.stat?.type === "file") throw new CsplitError("cannot overwrite an existing output with unknown input identity");
  }
  private async source(): Promise<ByteSource> {
    const { context } = this.lifecycle.budget;
    if (this.path === undefined) return context.stdin;
    const { fs, signal } = context;
    const entry = this.identity!;
    return (async function* () {
      const fh = await fs.open(entry.ino, { access: "read", signal });
      try {
        for (let position = 0n;;) {
          signal.throwIfAborted();
          const bytes = await fs.read(entry.ino, fh, position, 65536, { signal });
          signal.throwIfAborted();
          if (!(bytes instanceof Uint8Array)) throw new FsError("EIO");
          const length = byteLength.call(bytes) as number;
          if (length > 65536) throw new FsError("EIO");
          if (!length) break;
          position += BigInt(length);
          yield bytes;
        }
      } finally { await fs.release(entry.ino, fh); }
    })();
  }
  private appendLine(): void {
    const { budget } = this.lifecycle;
    budget.check(this.lineCount + 1, budget.limits.maxLines, "line count");
    this.reserve(this.partialBytes, 1);
    const line = new Uint8Array(this.partialBytes);
    let offset = 0;
    for (const part of this.partial) { line.set(part, offset); offset += part.length; }
    this.lines.set(++this.lineCount, line);
    this.partial = [];
    this.partialBytes = 0;
    this.reserve();
  }
  get(number: number): Uint8Array | undefined | Promise<Uint8Array | undefined> {
    if (this.lineCount >= number || this.ended) return this.lines.get(number);
    return this.getSlow(number);
  }
  private async getSlow(number: number): Promise<Uint8Array | undefined> {
    const { budget } = this.lifecycle;
    while (this.lineCount < number && !this.ended) {
      this.lifecycle.assertOpen();
      if (!this.iterator) await this.lifecycle.operation(async () => {
        this.iterator = (await this.source())[Symbol.asyncIterator]();
      });
      const result = await this.lifecycle.operation(() => this.path === undefined
        ? readStdin(this.iterator!, budget.context.signal)
        : this.iterator!.next());
      if (result.done) {
        this.ended = true;
        if (this.partialBytes) this.appendLine();
        break;
      }
      const chunk = result.value;
      if (!(chunk instanceof Uint8Array)) throw new CsplitError("input produced a non-byte chunk");
      const length = byteLength.call(chunk) as number;
      this.total += length;
      budget.check(this.total, budget.limits.maxInputBytes, "input bytes");
      if (!length) budget.check(++this.emptyChunks, budget.limits.maxEmptyChunks, "empty input chunks");
      budget.charge(length);
      budget.reserveBuffered(this.chunkAllocation, length);
      try {
        const owned = new Uint8Array(chunk);
        let start = 0;
        for (let offset = 0; offset < owned.length; offset++) {
          if (owned[offset] === 10) {
            const partBytes = offset + 1 - start;
            budget.check(this.partialBytes + partBytes, budget.limits.maxLineBytes, "line bytes");
            budget.check(this.lineCount + 1, budget.limits.maxLines, "line count");
            this.reserve(partBytes, 1);
            // Exact-size copies let consumed lines release their backing stores,
            // even when another line from the same producer chunk is retained.
            const part = owned.slice(start, offset + 1);
            this.bufferedBytes += partBytes;
            if (this.partialBytes === 0) this.lines.set(++this.lineCount, part);
            else {
              this.partialBytes += partBytes;
              this.partial.push(part);
              this.appendLine();
            }
            start = offset + 1;
          }
          if (offset % 4096 === 0) {
            budget.charge(Math.min(4096, owned.length - offset));
            { const cp = budget.checkpointWork(); if (cp) await cp; }
          }
        }
        if (start < owned.length) {
          const partBytes = owned.length - start;
          budget.check(this.partialBytes + partBytes, budget.limits.maxLineBytes, "line bytes");
          this.reserve(partBytes, 1);
          this.partial.push(owned.slice(start));
          this.partialBytes += partBytes;
          this.bufferedBytes += partBytes;
        }
      } finally { budget.reserveBuffered(this.chunkAllocation, 0); }
      { const cp = budget.checkpointWork(); if (cp) await cp; }
    }
    return this.lines.get(number);
  }
}

interface Output {
  readonly path: string;
  readonly metadataBytes: number;
  target?: FusePublicationTarget;
  file?: FuseCreatedEntry;
  owned?: FuseTreeCleanup;
  position: bigint;
  removed: boolean;
  elided: boolean;
  failed: boolean;
  size: number;
  buffer?: Uint8Array;
  buffered: number;
  cleanup(): Promise<void>;
}

export class Outputs {
  private index = 0;
  private attempts = 0;
  private current: Output | undefined;
  preserve = false;
  succeeded = false;
  constructor(readonly lifecycle: Lifecycle, readonly options: Options, readonly format: (index: number) => string, readonly input: Lines) {}
  async open(): Promise<void> {
    const { budget } = this.lifecycle;
    const { context, limits } = budget;
    const { fs, signal } = context;
    budget.check(++this.attempts, limits.maxFileAttempts, "output file attempts");
    budget.check(this.index + 1, limits.maxFiles, "output file count");
    const name = this.options.prefix + this.format(this.index);
    budget.check(name.length, limits.maxPathBytes, "output filename bytes");
    const path = resolvePath(raw(new TextEncoder().encode(context.cwd)), name);
    budget.check(dirname(path).split("/").filter(Boolean).length, limits.maxPathDepth, "path depth");
    if (!fs.create || !fs.write) throw new CsplitError("atomic output mutations are not supported");
    const metadataBytes = retainedOutputUnits + path.length * 2;
    const output: Output = { path, metadataBytes, position: 0n, removed: false, elided: false, failed: false, size: 0, buffered: 0, cleanup: async () => {} };
    budget.reserveBuffered(output, metadataBytes);
    output.cleanup = this.lifecycle.cleanup(async () => {
      delete output.buffer;
      output.buffered = 0;
      budget.reserveBuffered(output, 0);
      const failures: unknown[] = [];
      if (output.file) {
        try { await fs.release(output.file.ino, output.file.fh); } catch (error) { failures.push(error); }
        try { await fs.forget(output.file.ino, 1); } catch (error) { failures.push(error); }
        delete output.file;
      }
      if (output.owned) {
        try {
          if (!output.elided && (this.succeeded || this.options.keep || this.preserve)) await output.owned.close();
          else { await output.owned.remove(); output.removed = true; }
        } catch (error) { if (!missing(error) && !(error instanceof FsError && error.code === "EAGAIN")) failures.push(error); }
      }
      try { await output.target?.forget(); } catch (error) { failures.push(error); }
      delete output.target;
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "csplit output cleanup failed");
    });
    try {
      await this.lifecycle.operation(async () => {
        output.target = await resolveFusePublicationTarget(fs, new BytePath(bytes(path)), { signal, followFinal: false });
        const existing = output.target.entry;
        if (existing && existing.attr.type !== "file") throw new CsplitError(`unsafe output file ${budget.quote(name)}`);
        this.input.assertOutput(path, existing);
        if (existing && !existing.attr.revision) throw new FsError("ENOTSUP");
        output.file = await fs.create!(output.target.parent, output.target.name, {
          signal, flag: existing ? "w" : "wx", access: "write", ancestors: output.target.ancestors,
          expected: existing?.attr.revision ?? null, ownCleanup: true,
        });
        if (!output.file.cleanup) throw new FsError("ENOTSUP", { message: "creation did not transfer cleanup authority" });
        output.owned = output.file.cleanup;
      });
      this.index++;
      this.current = output;
    } catch (error) {
      if (error instanceof FsError) throw new CsplitError(`${name}: ${fsDetail(error)}`);
      throw error;
    }
  }
  private async flush(output: Output): Promise<void> {
    if (!output.buffered) return;
    const { context } = this.lifecycle.budget;
    const { fs, signal } = context;
    const file = output.file!;
    try {
      await this.lifecycle.operation(() => writeFileOutput(context, output.buffer!.subarray(0, output.buffered), async chunk => {
        for (let offset = 0; offset < chunk.length;) {
          signal.throwIfAborted();
          const count = await fs.write!(file.ino, file.fh, output.position, chunk.subarray(offset), { signal });
          if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length - offset) throw new FsError("EIO");
          offset += count; output.position += BigInt(count);
        }
        output.buffered = 0;
      }));
    } catch (error) { output.failed = true; throw error; }
  }
  write(value: Uint8Array): void | Promise<void> {
    const output = this.current;
    if (!output) throw new CsplitError("output is not open");
    const { budget } = this.lifecycle;
    budget.fileBytes(value.length);
    if (!output.buffer) {
      const capacity = Math.min(outputBufferBytes, budget.limits.maxBufferedBytes);
      budget.reserveBuffered(output, output.metadataBytes + capacity);
      output.buffer = new Uint8Array(capacity);
    }
    if (output.buffered + value.length < output.buffer.length) {
      this.lifecycle.assertOpen();
      output.buffer.set(value, output.buffered);
      output.buffered += value.length;
      output.size += value.length;
      return;
    }
    return this.writeSlow(output, value);
  }
  private async writeSlow(output: Output, value: Uint8Array): Promise<void> {
    for (let offset = 0; offset < value.length;) {
      this.lifecycle.assertOpen();
      const count = Math.min(value.length - offset, output.buffer!.length - output.buffered);
      output.buffer!.set(value.subarray(offset, offset + count), output.buffered);
      output.buffered += count;
      output.size += count;
      offset += count;
      if (output.buffered === output.buffer!.length) await this.flush(output);
    }
  }
  async finish(): Promise<void> {
    const output = this.current;
    if (!output) return;
    this.current = undefined;
    if (output.failed) return;
    await this.flush(output);
    delete output.buffer;
    this.lifecycle.budget.reserveBuffered(output, output.metadataBytes);
    if (!output.size && this.options.elide) {
      output.elided = true;
      await output.cleanup();
      if (!output.removed) throw new CsplitError("output changed before empty-file removal");
      this.index--;
    } else if (!this.options.quiet) await this.lifecycle.budget.print(`${output.size}\n`);
  }
}

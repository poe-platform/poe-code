import { BytePath } from "@poe-code/safe-fs/contracts";
import { resolveFusePath, scopeFuseFileSystem, type FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
import { FsError, resolvePath, type ByteSink, type ByteSource } from "safe-bash-contracts";
import type { OutputOperation } from "safe-bash-contracts/output";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { Budget, HexdumpError, bytes, raw } from "./internal.js";

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const viewBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
const viewOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const viewLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;

export class Lifecycle {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly cleanups = new Set<() => Promise<void>>();
  private closing: Promise<void> | undefined;
  private bufferedOutput = "";
  private diagnostic: { destination: ByteSink; consumer: AbortSignal | undefined } | undefined;
  diagnosticCancellation: { reason: unknown } | undefined;
  constructor(readonly budget: Budget, output: OutputOperation, private readonly stdout: ByteSink, private readonly caller: AbortSignal) { output.registerCleanup(() => this.close()); }
  cleanup(action: () => Promise<void>): void { this.assertOpen(); this.cleanups.add(action); }
  forget(action: () => Promise<void>): void { this.cleanups.delete(action); }
  assertOpen(): void {
    this.budget.assertOpen();
    if (this.closing) throw new HexdumpError("command is closed");
  }
  private assertDiagnosticOpen(): void {
    this.caller.throwIfAborted();
    const consumer = this.diagnostic?.consumer;
    if (consumer?.aborted) {
      this.diagnosticCancellation = { reason: consumer.reason };
      consumer.throwIfAborted();
    }
  }
  async operation<Value>(action: () => Value | Promise<Value>, diagnostic = false, work = 1): Promise<Value> {
    if (diagnostic) this.assertDiagnosticOpen();
    else this.assertOpen();
    if (this.closing || this.budget.admission.closed) throw new HexdumpError("command is closed");
    if (!diagnostic) this.budget.charge(work);
    const pending = Promise.resolve().then(() => {
      if (diagnostic) this.assertDiagnosticOpen();
      else this.assertOpen();
      return action();
    });
    this.pending.add(pending);
    try {
      const value = await pending;
      if (diagnostic) this.assertDiagnosticOpen();
      else this.assertOpen();
      return value;
    }
    finally { this.pending.delete(pending); }
  }
  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      while (this.pending.size) await Promise.allSettled([...this.pending]);
      this.budget.retain(-this.bufferedOutput.length * 3);
      this.bufferedOutput = "";
      const failures: unknown[] = [];
      for (const cleanup of this.cleanups) {
        try { await cleanup(); } catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "hexdump cleanup failed");
    });
  }
  write(value: string, diagnostic = false, buffer = false): void | Promise<void> {
    if (!diagnostic) {
      this.assertOpen();
      const cleanup = this.budget.context.registerCleanup;
      const shellBudget = cleanup && filesystemOutputBudgets.get(cleanup);
      // Flush complete records before the counted sink must refuse the next one.
      // Older budgets without a remaining-byte capability retain per-record writes.
      const availableOutput = !shellBudget ? Infinity
        : "remainingBytes" in shellBudget && typeof shellBudget.remainingBytes === "function" ? shellBudget.remainingBytes() : 0;
      if (this.bufferedOutput && (this.bufferedOutput.length + value.length > Math.min(16384, availableOutput) || !this.budget.canRetain(value.length * 3))) {
        return this.flush().then(() => this.write(value, false, buffer));
      }
      this.budget.emitted(value.length, false);
      // Admit each record's work and memory before retaining it, including the
      // encoded bytes that will remain live until the consumer write settles.
      this.budget.charge();
      this.budget.retain(value.length * 3);
      this.bufferedOutput += value;
      if (!buffer || this.bufferedOutput.length >= Math.min(16384, availableOutput)) return this.flush();
      return;
    }
    this.budget.emitted(value.length, true);
    return this.operation(async () => {
      if (!this.diagnostic) {
        const sink = this.budget.context.stderr;
        this.assertDiagnosticOpen();
        const capability = sink.ownedOutput;
        this.assertDiagnosticOpen();
        const consumer = capability?.consumerClosed;
        this.diagnostic = { destination: capability ?? sink, consumer };
      }
      this.assertDiagnosticOpen();
      const destination = this.diagnostic.destination;
      const write = destination.write;
      this.assertDiagnosticOpen();
      await Reflect.apply(write, destination, [bytes(value)]);
    }, true);
  }
  async flush(): Promise<void> {
    const value = this.bufferedOutput;
    if (!value) return;
    this.bufferedOutput = "";
    try {
      await this.operation(async () => {
        const write = this.stdout.write;
        this.assertOpen();
        await Reflect.apply(write, this.stdout, [bytes(value)]);
      }, false, 0);
    } finally { this.budget.retain(-value.length * 3); }
  }
}

export class Reader {
  private iterator: AsyncIterator<Uint8Array> | undefined;
  private chunk: Uint8Array = new Uint8Array();
  private offset = 0;
  private ended = false;
  private empties = 0;
  private closed: Promise<void> | undefined;
  private release: (() => Promise<void>) | undefined;
  constructor(readonly name: string | undefined, readonly lifecycle: Lifecycle) {
    lifecycle.budget.retain(256);
    lifecycle.cleanup(this.close);
  }
  readonly close = (): Promise<void> => this.closed ??= Promise.resolve().then(async () => {
    try {
      try { if (!this.ended) await this.iterator?.return?.(); }
      finally { await this.release?.(); }
    }
    finally {
      this.iterator = undefined;
      this.lifecycle.budget.retain(-this.chunk.length - 256);
      this.chunk = new Uint8Array();
      this.lifecycle.forget(this.close);
    }
  });
  async open(skip: number, count: number): Promise<number> {
    const { budget } = this.lifecycle;
    return this.lifecycle.operation(async () => {
      let source: ByteSource;
      let skipped = 0;
      if (this.name === undefined) {
        if (skip > 0) throw new FsError("ESPIPE");
        source = budget.context.stdin;
      }
      else {
        if (this.name === "") throw new FsError("ENOENT", { path: this.name });
        const cwd = budget.context.cwd;
        this.lifecycle.assertOpen();
        const path = resolvePath(raw(new TextEncoder().encode(cwd)), this.name);
        const fs = scopeFuseFileSystem(budget.context.fs, () => this.lifecycle.assertOpen(), budget.signal);
        this.lifecycle.cleanup(() => fs.destroy());
        this.lifecycle.assertOpen();
        const controls = { signal: budget.signal };
        const resolved = await resolveFusePath(fs, new BytePath(bytes(path)), controls);
        let fh: FuseFileHandle | undefined;
        this.release = async () => {
          try { if (fh !== undefined) await fs.release(resolved.ino, fh); }
          finally { await resolved.forget(); }
        };
        this.lifecycle.assertOpen();
        const type = resolved.attr.type;
        if (this.name.endsWith("/") && type !== "directory") throw new FsError("ENOTDIR", { path });
        if (type === "directory") throw new FsError("EISDIR", { path });
        if (type !== "file" && type !== "character" && type !== "fifo") throw new FsError("ENOTSUP", { path });
        let positioned = false;
        if (type === "file") {
          if (fs.openReadRange) {
            try {
              fh = await fs.openReadRange(resolved.ino, BigInt(skip), count === Infinity ? undefined : BigInt(skip) + BigInt(count), controls);
              positioned = true;
            } catch (error) {
              this.lifecycle.assertOpen();
              if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
            }
          }
          if (fh === undefined && fs.openSnapshot) {
            try { fh = await fs.openSnapshot(resolved.ino, controls); }
            catch (error) {
              this.lifecycle.assertOpen();
              if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
            }
          }
        }
        if (fh === undefined) fh = await fs.open(resolved.ino, {
          access: "read", ...(type === "file" ? {} : { special: type }), ...controls,
        });
        const attr = await fs.getattr(resolved.ino, fh, controls);
        try {
          const info = await fs.fileInfo?.(resolved.ino, fh, controls);
          positioned ||= info?.seekable === true;
        }
        catch (error) {
          this.lifecycle.assertOpen();
          if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
        }
        this.lifecycle.assertOpen();
        // Only a capable regular handle supplies a size for skipping whole operands.
        positioned &&= attr.type === "file";
        if (skip > 0 && !positioned) throw new FsError("ESPIPE");
        if (positioned) skipped = Number(attr.size < BigInt(skip) ? attr.size : BigInt(skip));
        let position = BigInt(skipped);
        let remaining = positioned ? (skipped < skip ? 0 : count) : Infinity;
        const handle = fh;
        source = (async function* () {
          while (remaining > 0) {
            const maximum = Math.min(16384, remaining);
            const chunk = await fs.read(resolved.ino, handle, position, maximum, controls);
            const length = viewLength.call(chunk) as number;
            if (length > maximum) throw new FsError("EIO", { syscall: "read", path });
            if (!length) break;
            position += BigInt(length);
            remaining -= length;
            yield chunk;
          }
        })();
      }
      this.lifecycle.assertOpen();
      const factory = source[Symbol.asyncIterator];
      this.lifecycle.assertOpen();
      this.iterator = Reflect.apply(factory, source, []);
      return skipped;
    });
  }
  hasBufferedBytes(): boolean { return this.offset < this.chunk.length; }
  canReadBlockSync(size: number): boolean {
    const { budget } = this.lifecycle;
    return this.offset + size <= this.chunk.length && budget.canChargeWithoutCheckpoint(size);
  }
  readBlockSync(target: Uint8Array, size: number): void {
    const { budget } = this.lifecycle;
    budget.charge(size);
    for (let i = 0; i < size; i++) target[i] = this.chunk[this.offset + i]!;
    this.offset += size;
  }
  get(): number | Promise<number> {
    const { budget } = this.lifecycle;
    budget.charge();
    const cp = budget.checkpointWork();
    if (!cp && this.offset < this.chunk.length) {
      return this.chunk[this.offset++]!;
    }
    return this.getSlow(cp);
  }
  private async getSlow(cp: void | Promise<void>): Promise<number> {
    const { budget } = this.lifecycle;
    if (cp) await cp;
    while (this.offset === this.chunk.length) {
      if (this.ended) return -1;
      const cp2 = budget.checkpointWork();
      if (cp2) await cp2;
      const next = await this.lifecycle.operation(() => {
        const iterator = this.iterator!;
        const advance = iterator.next;
        this.lifecycle.assertOpen();
        return Reflect.apply(advance, iterator, []);
      });
      budget.retain(-this.chunk.length);
      this.chunk = new Uint8Array();
      this.offset = 0;
      const done = next.done;
      this.lifecycle.assertOpen();
      if (done) { this.ended = true; this.iterator = undefined; return -1; }
      const value = next.value;
      this.lifecycle.assertOpen();
      if (!(value instanceof Uint8Array)) throw new TypeError("hexdump input requires bytes");
      const buffer = viewBuffer.call(value) as ArrayBuffer;
      const offset = viewOffset.call(value) as number;
      const length = viewLength.call(value) as number;
      this.lifecycle.assertOpen();
      budget.inputBytes(length);
      budget.charge(length);
      budget.retain(length);
      try {
        if (viewOffset.call(value) !== offset || viewLength.call(value) < length) throw new TypeError("hexdump input extent changed during admission");
        this.chunk = new Uint8Array(new Uint8Array(buffer, offset, length));
      } catch (error) { budget.retain(-length); throw error; }
      if (!this.chunk.length) budget.check(++this.empties, budget.limits.maxEmptyChunks, "empty input chunks");
    }
    return this.chunk[this.offset++]!;
  }
}

export function fsDetail(error: FsError): string {
  const details: Partial<Record<FsError["code"], string>> = {
    EACCES: "Permission denied", EPERM: "Operation not permitted", ENOENT: "No such file or directory",
    EISDIR: "Is a directory", ENOTDIR: "Not a directory", EIO: "Input/output error", ELOOP: "Too many levels of symbolic links",
    ENAMETOOLONG: "File name too long", ENOTSUP: "Operation not supported", ESPIPE: "Illegal seek",
  };
  return details[error.code] ?? error.message;
}

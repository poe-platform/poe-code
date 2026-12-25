import type { ByteSink, ByteSource, FuseEntry } from "safe-bash-contracts";
import type { OutputOperation } from "safe-bash-contracts/output";
import { Budget, LineEndingError } from "./internal.js";

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const viewBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
const viewOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const viewLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;

export class Lifecycle {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly cleanups: (() => Promise<void>)[] = [];
  private closing: Promise<void> | undefined;
  private diagnosticDestination: { destination: ByteSink; consumer: AbortSignal | undefined } | undefined;
  diagnosticCancellation: { reason: unknown } | undefined;
  constructor(readonly budget: Budget, output: OutputOperation, private readonly captured: ByteSink, private readonly caller: AbortSignal, readonly admission: { closed: boolean }) { output.registerCleanup(() => this.close()); }
  assertOpen(): void { this.budget.assertOpen(); if (this.closing) throw new LineEndingError("command is closed"); }
  private assertDiagnosticOpen(): void {
    this.caller.throwIfAborted();
    this.budget.checkExecution();
    const consumer = this.diagnosticDestination?.consumer;
    if (consumer?.aborted) {
      this.diagnosticCancellation = { reason: consumer.reason };
      consumer.throwIfAborted();
    }
  }
  cleanup(action: () => Promise<void>): void { this.assertOpen(); this.cleanups.push(action); }
  async operation<Value>(action: () => Value | Promise<Value>): Promise<Value> {
    this.assertOpen();
    const pending = Promise.resolve().then(async () => { { const s = this.budget.step(); if (s) await s; } this.assertOpen(); return action(); });
    this.pending.add(pending);
    try { const value = await pending; this.assertOpen(); return value; }
    finally { this.pending.delete(pending); }
  }
  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      while (this.pending.size) await Promise.allSettled([...this.pending]);
      const failures: unknown[] = [];
      for (const close of this.cleanups) { try { await close(); } catch (error) { failures.push(error); } }
      try { this.budget.release(); } catch (error) { failures.push(error); }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "line-ending cleanup failed");
    });
  }
  async stdout(bytes: Uint8Array): Promise<void> {
    await this.operation(async () => {
      const write = this.captured.write;
      this.assertOpen();
      await Reflect.apply(write, this.captured, [bytes]);
    });
  }
  async diagnostic(text: string): Promise<void> {
    this.assertDiagnosticOpen();
    if (this.closing || this.admission.closed) throw new LineEndingError("command is closed");
    this.budget.check(text.length * 3, this.budget.limits.maxDiagnosticBytes, "diagnostic buffer bytes");
    const bytes = new TextEncoder().encode(text);
    this.budget.emitted(bytes.length, true);
    const pending = Promise.resolve().then(async () => {
      this.assertDiagnosticOpen();
      if (!this.diagnosticDestination) {
        const sink = this.budget.context.stderr;
        this.assertDiagnosticOpen();
        const capability = sink.ownedOutput;
        this.assertDiagnosticOpen();
        const consumer = capability?.consumerClosed;
        this.diagnosticDestination = { destination: capability ?? sink, consumer };
      }
      this.assertDiagnosticOpen();
      const destination = this.diagnosticDestination.destination;
      const write = destination.write;
      this.assertDiagnosticOpen();
      await Reflect.apply(write, destination, [bytes]);
    });
    this.pending.add(pending);
    try { await pending; this.assertDiagnosticOpen(); } finally { this.pending.delete(pending); }
  }
}

export class Reader {
  private iterator: AsyncIterator<Uint8Array> | undefined;
  private chunk: Uint8Array = new Uint8Array();
  private releaseChunk: (() => void) | undefined;
  private offset = 0;
  private ended = false;
  private empties = 0;
  private closing: Promise<void> | undefined;
  constructor(readonly life: Lifecycle) { life.cleanup(() => this.close()); }
  close(): Promise<void> {
    return this.closing ??= (async () => {
      try {
        if (!this.ended && this.iterator) {
          const iterator = this.iterator;
          const close = iterator.return;
          if (close) await Reflect.apply(close, iterator, []);
        }
      } finally {
        this.iterator = undefined;
        this.chunk = new Uint8Array();
        this.releaseChunk?.();
        this.releaseChunk = undefined;
      }
    })();
  }
  async open(entry?: FuseEntry): Promise<void> {
    const life = this.life;
    const { context, signal, limits } = life.budget;
    await life.operation(async () => {
      const source: ByteSource = entry ? (async function* () {
        const fs = context.fs;
        const open = fs.open;
        life.assertOpen();
        const fh = await open.call(fs, entry.ino, { access: "read", signal });
        try {
          const maximum = Math.min(65536, limits.chunkSize === Infinity ? 16_384 : limits.chunkSize);
          for (let position = 0n;;) {
            life.assertOpen();
            const read = fs.read;
            life.assertOpen();
            const bytes = await read.call(fs, entry.ino, fh, position, maximum, { signal });
            life.assertOpen();
            if (!(bytes instanceof Uint8Array)) throw new TypeError("line-ending input requires bytes");
            const length = viewLength.call(bytes) as number;
            if (length > maximum) throw new TypeError("line-ending input exceeded its byte bound");
            if (!length) return;
            position += BigInt(length);
            yield bytes;
          }
        } finally { await fs.release(entry.ino, fh); }
      })() : context.stdin;
      const factory = source[Symbol.asyncIterator];
      this.life.assertOpen();
      this.iterator = Reflect.apply(factory, source, []);
    });
  }
  get(): number | Promise<number> {
    const step = this.life.budget.step();
    if (!step && this.offset < this.chunk.length) {
      this.life.assertOpen();
      return this.chunk[this.offset++]!;
    }
    return this.getSlow(step);
  }
  beforeRead: (() => Promise<void>) | undefined;
  private async getSlow(step: void | Promise<void>): Promise<number> {
    if (step) await step;
    this.life.assertOpen();
    while (this.offset === this.chunk.length) {
      if (this.ended) return -1;
      await this.beforeRead?.();
      const next = await this.life.operation(() => {
        const iterator = this.iterator!;
        const advance = iterator.next;
        this.life.assertOpen();
        return Reflect.apply(advance, iterator, []);
      });
      this.chunk = new Uint8Array(); this.offset = 0;
      this.releaseChunk?.(); this.releaseChunk = undefined;
      const done = next.done;
      this.life.assertOpen();
      if (done) { this.ended = true; this.iterator = undefined; return -1; }
      const value = next.value;
      this.life.assertOpen();
      if (!(value instanceof Uint8Array)) throw new TypeError("line-ending input requires bytes");
      const buffer = viewBuffer.call(value) as ArrayBuffer;
      const offset = viewOffset.call(value) as number;
      const length = viewLength.call(value) as number;
      this.life.budget.incoming(length);
      const release = this.life.budget.reserve(length);
      try {
        if (viewOffset.call(value) !== offset || viewLength.call(value) < length) throw new TypeError("line-ending input extent changed during admission");
        this.chunk = new Uint8Array(new Uint8Array(buffer, offset, length));
        this.releaseChunk = release;
      } catch (error) { release(); throw error; }
      if (!this.chunk.length) this.life.budget.check(++this.empties, this.life.budget.limits.maxEmptyChunks, "empty input chunks");
    }
    return this.chunk[this.offset++]!;
  }
}

export class Writer {
  private buffer: Uint8Array;
  private readonly releaseBuffer: () => void;
  private used = 0;
  constructor(readonly life: Lifecycle, readonly publish: (bytes: Uint8Array) => Promise<void>) {
    const { chunkSize, maxBufferedBytes } = life.budget.limits;
    const size = Math.min(chunkSize === Infinity ? 16_384 : chunkSize, maxBufferedBytes);
    this.releaseBuffer = life.budget.reserve(size);
    try {
      this.buffer = new Uint8Array(size);
      life.cleanup(async () => { this.release(); });
    } catch (error) { this.releaseBuffer(); throw error; }
  }
  release(): void { this.buffer = new Uint8Array(); this.used = 0; this.releaseBuffer(); }
  put(byte: number): void | Promise<void> {
    const step = this.life.budget.step();
    if (step) return step.then(() => this.putAfterStep(byte));
    return this.putAfterStep(byte);
  }
  private putAfterStep(byte: number): void | Promise<void> {
    this.life.assertOpen();
    this.life.budget.emitted(1);
    this.buffer[this.used++] = byte;
    if (this.used === this.buffer.length) return this.flush();
  }
  async flush(): Promise<void> {
    this.life.assertOpen();
    if (!this.used) return;
    const size = this.used;
    const release = this.life.budget.reserve(size);
    try {
      await this.publish(this.buffer.slice(0, size));
      this.used = 0;
    } finally { release(); }
  }
}

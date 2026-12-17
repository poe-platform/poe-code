import type { CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Diagnostic, quote, unicodeLocale, wordMax } from "./args.js";
import { FileInput } from "./input.js";

export class RandomIntegers {
  private value = 0n;
  private maximum = 0n;
  private bytes = new Uint8Array();
  private offset = 0;
  private source: FileInput | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;
  private opening: Promise<void> | undefined;
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;

  constructor(private readonly context: CommandContext, private readonly name: string | undefined, private readonly maxBytes = Infinity) {
    this.signal = AbortSignal.any([context.signal, this.controller.signal]);
    context.registerCleanup?.(() => this.close());
  }

  open(): Promise<void> {
    if (this.closed) return Promise.reject(this.signal.reason);
    return this.opening ??= Promise.resolve().then(async () => {
      const signal = this.signal;
      signal.throwIfAborted();
      if (this.name === undefined) return;
      this.source = new FileInput({ ...this.context, signal }, this.maxBytes);
      await this.source.open(this.name);
      signal.throwIfAborted();
    });
  }

  close(): Promise<void> {
    this.closed = true;
    this.controller.abort(new Error("shuf random source is closed"));
    return this.closing ??= (async () => {
      await this.source?.close();
      this.bytes.fill(0);
      this.value = this.maximum = 0n;
    })();
  }

  seed(): void {
    if (this.bytes.length === 0) this.refill();
  }

  private refill(): void {
    if (this.bytes.length === 0) this.bytes = new Uint8Array(4096);
    this.offset = this.bytes.length;
    try {
      globalThis.crypto.getRandomValues(this.bytes);
      this.offset = 0;
    } catch (error) {
      this.bytes.fill(0);
      throw error;
    }
  }

  private async byte(): Promise<number> {
    this.signal.throwIfAborted();
    if (this.closed) throw new Error("shuf random source is closed");
    while (this.offset === this.bytes.length) {
      if (this.source) {
        const next = await this.source.next();
        this.signal.throwIfAborted();
        if (next.done) throw new Diagnostic(`shuf: ${quote(this.name!, unicodeLocale(this.context))}: end of file\n`);
        if (next.value.byteLength > this.maxBytes) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
        this.bytes = new Uint8Array(next.value);
      } else {
        this.refill();
      }
      this.offset = 0;
      this.signal.throwIfAborted();
    }
    return this.bytes[this.offset++]!;
  }

  chooseSync(size: bigint): bigint {
    if (size < 1n || size > wordMax) throw new RangeError("shuf choice size out of range");
    const target = size - 1n;
    while (true) {
      this.signal.throwIfAborted();
      if (this.closed) throw new Error("shuf random source is closed");
      while (this.maximum < target) {
        if (this.offset === this.bytes.length) {
          this.refill();
          this.offset = 0;
        }
        this.value = ((this.value << 8n) + BigInt(this.bytes[this.offset++]!)) & wordMax;
        this.maximum = ((this.maximum << 8n) + 255n) & wordMax;
      }
      if (this.maximum === target) {
        const chosen = this.value;
        this.value = this.maximum = 0n;
        return chosen;
      }
      const excess = this.maximum - target;
      const unusable = excess % size;
      const remainder = this.value % size;
      if (this.value <= this.maximum - unusable) {
        this.value /= size;
        this.maximum = excess / size;
        return remainder;
      }
      this.value = remainder;
      this.maximum = unusable - 1n;
    }
  }

  /** Fill a fresh dense table in one pass; no further draws use this sampler. */
  async fillDense(ids: Uint32Array, count: number): Promise<void> {
    let maximum = 0;
    let value = 0;
    for (let index = 0; index < count; index++) {
      const size = ids.length - index;
      const target = size - 1;
      let attempts = 0;
      while (true) {
        this.signal.throwIfAborted();
        if (++attempts % 256 === 0) await yieldTurn(this.signal);
        // Before refill maximum < size - 1; each byte keeps arithmetic below 2^40.
        while (maximum < target) {
          const byte = this.offset < this.bytes.length ? this.bytes[this.offset++]! : await this.byte();
          value = value * 256 + byte;
          maximum = maximum * 256 + 255;
        }
        const excess = maximum - target;
        const unusable = excess % size;
        const remainder = value % size;
        if (value <= maximum - unusable) {
          value = Math.floor(value / size);
          maximum = Math.floor(excess / size);
          const chosen = index + remainder;
          const picked = (ids[chosen] || chosen + 1) - 1;
          if (chosen !== index) ids[chosen] = ids[index] || index + 1;
          ids[index] = picked;
          break;
        }
        value = remainder;
        maximum = unusable - 1;
      }
      if (index % 1024 === 1023) await yieldTurn(this.signal);
    }
  }

  async choose(size: bigint): Promise<bigint> {
    if (size < 1n || size > wordMax) throw new RangeError("shuf choice size out of range");
    const target = size - 1n;
    let attempts = 0;
    while (true) {
      this.signal.throwIfAborted();
      if (++attempts % 256 === 0) await yieldTurn(this.signal);
      while (this.maximum < target) {
        this.value = ((this.value << 8n) + BigInt(await this.byte())) & wordMax;
        this.maximum = ((this.maximum << 8n) + 255n) & wordMax;
      }
      if (this.maximum === target) {
        const chosen = this.value;
        this.value = this.maximum = 0n;
        return chosen;
      }
      const excess = this.maximum - target;
      const unusable = excess % size;
      const remainder = this.value % size;
      if (this.value <= this.maximum - unusable) {
        this.value /= size;
        this.maximum = excess / size;
        return remainder;
      }
      this.value = remainder;
      this.maximum = unusable - 1n;
    }
  }
}

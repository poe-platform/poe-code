import { readFuseFileStream, statFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { FsError, type ByteSource } from "safe-bash-contracts";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import type { OutputOperation } from "safe-bash-contracts/output";
import { Budget, TsortError, bytes, fileQuote, raw } from "./internal.js";

export class Lifecycle {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly cleanups: (() => Promise<void>)[] = [];
  private closing: Promise<void> | undefined;
  private pendingStdout = "";
  constructor(readonly budget: Budget, output: OutputOperation) { output.registerCleanup(() => this.close()); }
  cleanup(action: () => Promise<void>): void { this.assertOpen(); this.cleanups.push(action); }
  assertOpen(): void {
    this.budget.assertSignalOpen();
    if (this.closing) throw new TsortError("command is closed");
  }
  async flush(): Promise<void> {
    if (!this.pendingStdout.length) return;
    const chunk = this.pendingStdout;
    this.pendingStdout = "";
    try {
      await this.operation(async () => {
        const sink = this.budget.context.stdout;
        this.assertOpen();
        const destination = sink.ownedOutput ?? sink;
        this.assertOpen();
        const write = destination.write;
        this.assertOpen();
        await Reflect.apply(write, destination, [bytes(chunk)]);
      }, true);
    } finally { this.budget.retain(-chunk.length * 3); }
  }
  async operation<Value>(action: () => Value | Promise<Value>, diagnostic = false): Promise<Value> {
    this.assertOpen();
    if (!diagnostic) this.budget.charge();
    const pending = Promise.resolve().then(() => { this.assertOpen(); return action(); });
    this.pending.add(pending);
    try { const value = await pending; this.assertOpen(); return value; }
    finally { this.pending.delete(pending); }
  }
  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      while (this.pending.size) await Promise.allSettled([...this.pending]);
      this.budget.retain(-this.pendingStdout.length * 3);
      this.pendingStdout = "";
      const failures: unknown[] = [];
      for (const cleanup of this.cleanups) {
        try { await cleanup(); } catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "tsort cleanup failed");
    });
  }
  write(value: string, diagnostic = false): void | Promise<void> {
    if (!diagnostic) {
      this.assertOpen();
      const cleanup = this.budget.context.registerCleanup;
      const shellBudget = Number.isFinite(this.budget.limits.maxBufferedBytes) && cleanup
        ? filesystemOutputBudgets.get(cleanup) : undefined;
      // Older hosts cannot expose remaining output capacity; keep their per-node admission.
      const capacity = Math.min(16384, !shellBudget ? Infinity
        : "remainingBytes" in shellBudget && typeof shellBudget.remainingBytes === "function" ? shellBudget.remainingBytes() : 0);
      if (this.pendingStdout.length && (this.pendingStdout.length + value.length > capacity || !this.budget.canRetain(value.length * 3))) {
        return this.flush().then(() => this.write(value));
      }
      this.budget.emitted(value.length, false);
      this.assertOpen();
      if (!value.length) return;
      this.budget.retain(value.length * 3);
      this.pendingStdout += value;
      if (this.pendingStdout.length >= capacity) return this.flush();
      return;
    }
    return this.writeDiagnostic(value);
  }
  private async writeDiagnostic(value: string): Promise<void> {
    const diagnostic = true;
    if (this.pendingStdout.length) await this.flush();
    this.budget.emitted(value.length, true);
    await this.operation(async () => {
      const sink = this.budget.context.stderr;
      this.assertOpen();
      const destination = sink.ownedOutput ?? sink;
      this.assertOpen();
      const write = destination.write;
      this.assertOpen();
      await Reflect.apply(write, destination, [bytes(value)]);
    }, diagnostic);
  }
}

export class Reader {
  private iterator: AsyncIterator<Uint8Array> | undefined;
  private chunk: Uint8Array = new Uint8Array();
  private offset = 0;
  private ended = false;
  private empties = 0;
  constructor(readonly name: string, readonly lifecycle: Lifecycle) {
    lifecycle.cleanup(async () => {
      try { if (!this.ended) await this.iterator?.return?.(); }
      finally {
        this.iterator = undefined;
          lifecycle.budget.retain(-this.chunk.length);
        this.chunk = new Uint8Array();
      }
    });
  }
  async open(): Promise<void> {
    const { budget } = this.lifecycle;
    try {
      await this.lifecycle.operation(async () => {
        let source: ByteSource;
        if (this.name === "-") source = budget.context.stdin;
        else {
          if (this.name === "") throw new FsError("ENOENT", { path: this.name });
          const path = new BytePath(bytes(this.name.startsWith("/") ? this.name
            : `${raw(new TextEncoder().encode(budget.context.cwd))}/${this.name}`));
          const fs = scopeFuseFileSystem(budget.context.fs, () => this.lifecycle.assertOpen(), budget.signal);
          this.lifecycle.cleanup(() => fs.destroy());
          this.lifecycle.assertOpen();
          const stat = await statFusePath(fs, path, { signal: budget.signal });
          this.lifecycle.assertOpen();
          if (stat.type === "directory") throw new TsortError(`${fileQuote(this.name, budget.context.env)}: read error: Is a directory`);
          if (stat.type !== "file" && stat.type !== "character") throw new FsError("ENOTSUP", { path: this.name });
          source = readFuseFileStream(fs, path, { signal: budget.signal, chunkSize: 16384, maxBytes: budget.remainingInputBytes });
        }
        this.lifecycle.assertOpen();
        const factory = source[Symbol.asyncIterator];
        this.lifecycle.assertOpen();
        this.iterator = Reflect.apply(factory, source, []);
      });
    } catch (error) {
      if (error instanceof FsError) throw new TsortError(`${fileQuote(this.name, budget.context.env)}: ${fsDetail(error)}`);
      throw error;
    }
  }
  get(): number | Promise<number> {
    const { budget } = this.lifecycle;
    budget.charge();
    const cp = budget.checkpointWork();
    if (!cp && this.offset < this.chunk.length) return this.chunk[this.offset++]!;
    return this.getSlow(cp);
  }
  private async getSlow(cp: void | Promise<void>): Promise<number> {
    const { budget } = this.lifecycle;
    if (cp) await cp;
    while (this.offset === this.chunk.length) {
      if (this.ended) return -1;
      let next: IteratorResult<Uint8Array>;
      try {
        next = await this.lifecycle.operation(() => {
          const iterator = this.iterator!;
          const advance = iterator.next;
          this.lifecycle.assertOpen();
          return Reflect.apply(advance, iterator, []);
        });
      }
      catch (error) {
        if (error instanceof FsError && error.code === "EFBIG" && error.syscall === "readFile") throw new TsortError("input bytes limit exceeded");
        if (error instanceof FsError) throw new TsortError(`${fileQuote(this.name, budget.context.env)}: read error: ${fsDetail(error)}`);
        throw error;
      }
      budget.retain(-this.chunk.length);
      this.chunk = new Uint8Array();
      this.offset = 0;
      if (next.done) { this.ended = true; this.iterator = undefined; return -1; }
      if (!(next.value instanceof Uint8Array)) throw new TypeError("tsort input requires bytes");
      budget.inputBytes(next.value.length);
      budget.charge(next.value.length);
      budget.retain(next.value.length);
      this.chunk = Uint8Array.from(next.value);
      if (!this.chunk.length) budget.check(++this.empties, budget.limits.maxEmptyChunks, "empty input chunks");
    }
    return this.chunk[this.offset++]!;
  }
}

function fsDetail(error: FsError): string {
  const details: Partial<Record<FsError["code"], string>> = {
    EACCES: "Permission denied", EPERM: "Operation not permitted", ENOENT: "No such file or directory",
    EISDIR: "Is a directory", ENOTDIR: "Not a directory", EIO: "Input/output error", ELOOP: "Too many levels of symbolic links",
    ENAMETOOLONG: "File name too long", ENOTSUP: "Operation not supported",
  };
  return details[error.code] ?? error.message;
}

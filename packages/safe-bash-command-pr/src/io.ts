import { statFusePath, readFuseFileStream } from "safe-bash-contracts/filesystem";
import { FsError, resolvePath, type ByteSource, type FuseStat } from "safe-bash-contracts";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import type { OutputOperation } from "safe-bash-contracts/output";
import { Budget, PrError, PrReadError, bytes, fileQuote, pathText } from "./internal.js";

export class Lifecycle {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly cleanups: (() => Promise<void>)[] = [];
  private closing: Promise<void> | undefined;
  private pendingStdout = "";
  constructor(readonly budget: Budget, output: OutputOperation) { output.registerCleanup(() => this.close()); }
  cleanup(action: () => Promise<void>): void { this.assertOpen(); this.cleanups.push(action); }
  assertOpen(): void {
    this.budget.assertSignalOpen();
    if (this.closing) throw new PrError("command is closed");
  }
  hasPendingStdout(): boolean { return this.pendingStdout.length > 0; }
  takeStdoutSync(): string {
    const chunk = this.pendingStdout;
    this.pendingStdout = "";
    this.budget.retain(-chunk.length * 3);
    return chunk;
  }
  async operation<Value>(action: () => Value | Promise<Value>, admitted = false): Promise<Value> {
    this.assertOpen();
    if (!admitted) this.budget.charge();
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
      if (failures.length > 1) throw new AggregateError(failures, "pr cleanup failed");
    });
  }
  async flush(): Promise<void> {
    if (!this.pendingStdout.length) return;
    const chunk = this.pendingStdout;
    this.pendingStdout = "";
    const { budget } = this;
    try {
      await this.operation(async () => {
        const sink = budget.context.stdout;
        this.assertOpen();
        const destination = sink.ownedOutput ?? sink;
        this.assertOpen();
        const write = destination.write;
        this.assertOpen();
        await Reflect.apply(write, destination, [bytes(chunk)]);
      }, true);
    } finally { budget.retain(-chunk.length * 3); }
  }
  async write(value: string, diagnostic = false): Promise<void> {
    const p = this.writeSyncOrAsync(value, diagnostic);
    if (p) await p;
  }
  writeSyncOrAsync(value: string, diagnostic = false, renderingBytes = 0): void | Promise<void> {
    const { budget } = this;
    if (!diagnostic) {
      this.assertOpen();
      const cleanup = budget.context.registerCleanup;
      const shellBudget = cleanup && filesystemOutputBudgets.get(cleanup);
      const availableOutput = !shellBudget ? Infinity
        : "remainingBytes" in shellBudget && typeof shellBudget.remainingBytes === "function" ? shellBudget.remainingBytes() : 0;
      if (this.pendingStdout.length && (this.pendingStdout.length + value.length > Math.min(16384, availableOutput) || !budget.canRetain(value.length * 3))) {
        budget.retain(value.length * 2);
        return this.flush().finally(() => budget.retain(-value.length * 2))
          .then(() => this.writeSyncOrAsync(value, false, renderingBytes));
      }
      budget.emitted(value.length, false);
      this.assertOpen();
      budget.charge();
      if (!value.length) return;
      budget.retain(value.length * 3);
      this.pendingStdout += value;
      if (!budget.canRetain(renderingBytes) || this.pendingStdout.length >= Math.min(16384, availableOutput)) return this.flush();
      return;
    }
    return this.writeDiagnosticSlow(value);
  }
  private async writeDiagnosticSlow(value: string): Promise<void> {
    const { budget } = this;
    if (this.pendingStdout.length) await this.flush();
    budget.emitted(value.length, true);
    await this.operation(async () => {
      const sink = budget.context.stderr;
      this.assertOpen();
      const destination = sink.ownedOutput ?? sink;
      this.assertOpen();
      const write = destination.write;
      this.assertOpen();
      await Reflect.apply(write, destination, [bytes(value)]);
    }, true);
  }
}

export class Reader {
  private iterator: AsyncIterator<Uint8Array> | undefined;
  private chunk: Uint8Array = new Uint8Array();
  private offset = 0;
  private pushed = -1;
  private ended = false;
  private empties = 0;
  private length = 0;
  private path: string | undefined;
  stat: FuseStat | undefined;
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
    if (this.name === "-") return;
    const { budget } = this.lifecycle;
    this.path = resolvePath(budget.context.cwd, pathText(this.name));
    this.stat = await this.lifecycle.operation(() => statFusePath(budget.context.fs, this.path!, { signal: budget.signal }));
    if (this.stat.type !== "file" && this.stat.type !== "directory" && this.stat.type !== "character") throw new FsError("ENOTSUP", { path: this.path });
  }
  private async acquire(): Promise<void> {
    const { budget } = this.lifecycle;
    await this.lifecycle.operation(async () => {
      const source: ByteSource = this.path === undefined ? budget.context.stdin
        : readFuseFileStream(budget.context.fs, this.path, { signal: budget.signal, chunkSize: 16_384 });
      this.lifecycle.assertOpen();
      const factory = source[Symbol.asyncIterator];
      this.lifecycle.assertOpen();
      this.iterator = Reflect.apply(factory, source, []);
    });
  }
  initFromBytes(content: Uint8Array): void {
    this.chunk = content;
    this.offset = 0;
    this.ended = true;
  }
  unget(value: number): void { this.pushed = value; }
  get(): number | Promise<number> {
    const { budget } = this.lifecycle;
    budget.charge();
    const cp = budget.checkpointWork();
    if (!cp && this.stat?.type !== "directory") {
      if (this.pushed >= 0) { const value = this.pushed; this.pushed = -1; return value; }
      if (this.offset < this.chunk.length) {
        const value = this.chunk[this.offset++]!;
        if (value === 10 || value === 12) { this.length = 0; budget.line(); }
        else budget.check(++this.length, budget.limits.maxLineBytes, "input line bytes");
        return value;
      }
      if (this.ended) {
        if (this.length > 0) { this.length = 0; budget.line(); }
        return -1;
      }
    }
    return this.getSlow(cp);
  }
  private async getSlow(cp: void | Promise<void>): Promise<number> {
    const { budget } = this.lifecycle;
    if (cp) await cp;
    if (this.stat?.type === "directory") throw new PrReadError(`${fileQuote(this.name)}: Is a directory`);
    if (this.pushed >= 0) { const value = this.pushed; this.pushed = -1; return value; }
    while (this.offset === this.chunk.length) {
      if (this.ended) return -1;
      if (this.lifecycle.hasPendingStdout()) await this.lifecycle.flush();
      let next: IteratorResult<Uint8Array>;
      try {
        if (!this.iterator) await this.acquire();
        next = await this.lifecycle.operation(() => {
          const iterator = this.iterator!;
          const advance = iterator.next;
          this.lifecycle.assertOpen();
          return Reflect.apply(advance, iterator, []);
        });
      } catch (error) {
        if (error instanceof FsError) throw new PrReadError(`${fileQuote(this.name === "-" ? "standard input" : this.name)}: ${fsDetail(error)}`);
        throw error;
      }
      budget.retain(-this.chunk.length);
      this.chunk = new Uint8Array();
      this.offset = 0;
      if (next.done) {
        this.ended = true;
        this.iterator = undefined;
        if (this.length > 0) { this.length = 0; budget.line(); }
        return -1;
      }
      if (!(next.value instanceof Uint8Array)) throw new TypeError("pr input requires bytes");
      budget.inputBytes(next.value.length);
      budget.retain(next.value.length);
      this.chunk = Uint8Array.from(next.value);
      if (!this.chunk.length) budget.check(++this.empties, budget.limits.maxEmptyChunks, "empty input chunks");
    }
    const value = this.chunk[this.offset++]!;
    if (value === 10 || value === 12) { this.length = 0; budget.line(); }
    else budget.check(++this.length, budget.limits.maxLineBytes, "input line bytes");
    return value;
  }
}

export function fsDetail(error: FsError): string {
  const details: Partial<Record<FsError["code"], string>> = {
    EACCES: "Permission denied", EPERM: "Operation not permitted", ENOENT: "No such file or directory",
    EISDIR: "Is a directory", ENOTDIR: "Not a directory", EIO: "Input/output error", ELOOP: "Too many levels of symbolic links",
    ENAMETOOLONG: "File name too long", ENOTSUP: "Operation not supported",
  };
  return details[error.code] ?? error.message;
}

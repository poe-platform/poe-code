import { BytePath } from "@poe-code/safe-fs/contracts";
import { scopeFuseFileSystem, resolveFusePath, readFuseFileStream, openFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { ResolvedFusePath } from "@poe-code/safe-fs";
import {
collectBytes,FsError,isFsError,readBytes,
type ByteSource,type CommandContext,type CommandDefinition,type FuseStat,
} from "safe-bash-contracts";
import { PublicDiagnostic,publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { monotonicNow, yieldTurn } from "safe-bash-contracts/yield";
import { byteLength,decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { pathOf } from "safe-bash-io-engine/internal";

/** Lossless map key for text and byte operands referring to the same path. */
export function diffPathKey(path: string | BytePath): string {
  return decodeBytes(typeof path === "string" ? encodeBytes(path) : path.bytes(), "latin1");
}

export function absoluteDiffPath(context: Pick<CommandContext, "cwd">, path: string | BytePath): string | BytePath {
  if (typeof path === "string") return pathOf(context, path);
  const bytes = path.bytes();
  if (bytes[0] === 47) return path;
  const prefix = encodeBytes(context.cwd.endsWith("/") ? context.cwd : context.cwd + "/");
  const absolute = new Uint8Array(prefix.length + bytes.length);
  absolute.set(prefix); absolute.set(bytes, prefix.length);
  return new BytePath(absolute);
}

export interface DiffPatchOptions {
  readonly replace?: boolean;
  readonly maxInputBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxLines?: number;
  readonly maxWork?: number;
  readonly maxMatrixCells?: number;
  readonly maxFiles?: number;
  readonly maxHunks?: number;
  readonly maxExcludePatterns?: number;
  readonly maxExcludePatternBytes?: number;
}

export class ToolError extends PublicDiagnostic {
  constructor(message: string, readonly exitCode = 2) { super(message); }
}

export class Budget {
  readonly limits: Required<Omit<DiffPatchOptions, "replace">>;
  readonly inspected = new Map<string, ResolvedFusePath>();
  private inputBytes = 0;
  private outputBytes = 0;
  private lines = 0;
  private work = 0;
  private nextYield = 4096;
  private lastCheckpointTime: number | undefined;
  private nextYieldTime = 0;
  private files = 0;
  private hunks = 0;

  get maxBufferBytes(): number { return this.limits.maxInputBytes; }
  get remainingWork(): number { return this.limits.maxWork - this.work; }
  get remainingFiles(): number { return this.limits.maxFiles - this.files; }

  readonly context: CommandContext;
  constructor(context: CommandContext, options: DiffPatchOptions) {
    this.limits = {
      maxInputBytes: options.maxInputBytes ?? Infinity,
      maxOutputBytes: options.maxOutputBytes ?? Infinity,
      maxLines: options.maxLines ?? Infinity,
      maxWork: options.maxWork ?? Infinity,
      maxMatrixCells: options.maxMatrixCells ?? Infinity,
      maxFiles: options.maxFiles ?? Infinity,
      maxHunks: options.maxHunks ?? Infinity,
      maxExcludePatterns: options.maxExcludePatterns ?? Infinity,
      maxExcludePatternBytes: options.maxExcludePatternBytes ?? Infinity,
    };
    for (const [name, value] of Object.entries(options).filter(([name]) => name !== "replace")) {
      if (value !== undefined && value !== Infinity && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)) throw new ToolError(`${name} must be a positive safe integer or Infinity`);
    }
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    this.context = { ...context, fs };
    context.registerCleanup?.(() => fs.destroy());
  }
  close(): Promise<void> { return this.context.fs.destroy(); }
  async clearInspected(): Promise<void> {
    const entries = [...this.inspected.values()];
    this.inspected.clear();
    const results = await Promise.allSettled(entries.map(entry => entry.forget()));
    const failed = results.find(result => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }
  step(amount = 1): void {
    this.context.signal.throwIfAborted();
    this.work += amount;
    if (this.work > this.limits.maxWork) throw new ToolError("work limit exceeded");
  }

  checkpoint(): void | Promise<void> {
    this.context.signal.throwIfAborted();
    if (this.work >= this.nextYield) {
      this.nextYield = this.work + 4096;
      const now = monotonicNow();
      const previous = this.lastCheckpointTime;
      this.lastCheckpointTime = now;
      // Always admit the first turn; stalled clocks must not starve cancellation.
      if (previous === undefined || now <= previous || now >= this.nextYieldTime) {
        return yieldTurn(this.context.signal).then(() => {
          this.lastCheckpointTime = monotonicNow();
          this.nextYieldTime = this.lastCheckpointTime + 16;
        });
      }
    }
  }

  file(): void {
    this.step();
    if (++this.files > this.limits.maxFiles) throw new ToolError("file/entry limit exceeded");
  }

  hunk(): void {
    this.step();
    if (++this.hunks > this.limits.maxHunks) throw new ToolError("hunk limit exceeded");
  }

  private static readonly utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

  text(bytes: Uint8Array): string {
    if (bytes.includes(0)) throw new ToolError("binary input is unsupported (NUL byte)");
    try { return Budget.utf8Decoder.decode(bytes); }
    catch { throw new ToolError("binary input is unsupported (invalid UTF-8)"); }
  }

  countLines(count: number): void {
    this.lines += count;
    if (this.lines > this.limits.maxLines) throw new ToolError("line limit exceeded");
  }

  async split(text: string): Promise<string[]> {
    this.context.signal.throwIfAborted();
    const result: string[] = [];
    let start = 0;
    for (let offset = 0; offset < text.length; offset++) {
      this.step();
      { const c = this.checkpoint(); if (c) await c; }
      if (offset === start) this.countLines(1);
      if (text.charCodeAt(offset) === 10) {
        result.push(text.slice(start, offset + 1));
        start = offset + 1;
      }
    }
    if (start < text.length) result.push(text.slice(start));
    return result;
  }

  async read(path: string | BytePath, encoding: "utf8" | "latin1" = "utf8"): Promise<string> {
    this.context.signal.throwIfAborted();
    const remaining = Math.min(this.limits.maxInputBytes, this.context.inputBudget?.maxBytes ?? Infinity) - this.inputBytes;
    const source = path === "-" ? this.context.stdin : readFuseFileStream(this.context.fs, path, { signal: this.context.signal });
    const bytes = await collectBytes(this.chunks(source), { signal: this.context.signal, ...(Number.isFinite(remaining) ? { maxBytes: remaining } : {}) });
    return encoding === "latin1" ? decodeBytes(encodeBytes(bytes), "latin1") : this.text(bytes);
  }

  async readDiff(path: string | BytePath, encoding: "utf8" | "latin1" = "utf8"): Promise<string> {
    const bytes = await collectBytes(this.diffSource(path), { signal: this.context.signal });
    return encoding === "latin1" ? decodeBytes(bytes, "latin1") : this.text(bytes);
  }

  /** Owned blocks from a revision-guarded retained file; consumers must consume and close the iterator. */
  async *diffSource(path: string | BytePath): AsyncGenerator<Uint8Array> {
    const { fs, signal } = this.context;
    const key = diffPathKey(path);
    const expected = this.inspected.get(key);
    const verifyAncestors = async () => {
      const parts = key.split("/").filter(Boolean);
      let current = "";
      for (let index = -1; index < parts.length - 1; index++) {
        // Each prefix resolution walks from the root through all its components.
        this.step(index + 2);
        { const c = this.checkpoint(); if (c) await c; }
        if (index >= 0) current += `/${parts[index]!}`;
        const ancestor = current || "/";
        const wanted = this.inspected.get(ancestor);
        const actual = await resolveFusePath(fs, new BytePath(encodeBytes(ancestor, "latin1")), { signal });
        try { if (!wanted || actual.ino !== wanted.ino) throw new ToolError("diff input ancestry changed"); }
        finally { await actual.forget(); }
      }
    };
    if (!expected) throw new ToolError("diff input requires inspected retained reads");
    await verifyAncestors();
    const handle = await openFuseFile(fs, path, { flag: "r", signal });
    try {
      signal.throwIfAborted();
      const revision = expected.attr.revision;
      if (!revision) throw new ToolError("diff input requires revision guards");
      const stat = await fs.getattr(handle.ino, handle.fh, { expected: revision, signal }).catch(error => {
        signal.throwIfAborted();
        if (isFsError(error) && error.code === "EAGAIN") throw new ToolError("diff input changed while opening");
        if (isFsError(error) && error.code === "ENOTSUP") throw new ToolError("diff input requires revision guards");
        throw error;
      });
      signal.throwIfAborted();
      if (handle.ino !== expected.ino || stat.size !== expected.attr.size)
        throw new ToolError("diff input changed while opening");
      await verifyAncestors();
      const remaining = Math.min(this.limits.maxInputBytes, this.context.inputBudget?.maxBytes ?? Infinity) - this.inputBytes;
      if (Number.isFinite(remaining) && stat.size > BigInt(remaining)) throw new ToolError("input byte limit exceeded");
      if (stat.size < 0n) throw new ToolError("invalid diff input size");
      let position = 0n;
      while (position < stat.size) {
        this.step();
        { const c = this.checkpoint(); if (c) await c; }
        const size = Number(stat.size - position > 65536n ? 65536n : stat.size - position);
        const chunk = await fs.read(handle.ino, handle.fh, position, size, { signal });
        signal.throwIfAborted();
        if (!chunk.length || chunk.length > size) throw new ToolError("diff input changed while reading");
        this.input(chunk.length);
        if (this.inputBytes > this.limits.maxInputBytes) throw new ToolError("input byte limit exceeded");
        position += BigInt(chunk.length);
        yield new Uint8Array(chunk);
      }
      const after = await fs.getattr(handle.ino, handle.fh, { expected: revision, signal }).catch(error => {
        signal.throwIfAborted();
        if (isFsError(error) && error.code === "EAGAIN") throw new ToolError("diff input changed while reading");
        if (isFsError(error) && error.code === "ENOTSUP") throw new ToolError("diff input requires revision guards");
        throw error;
      });
      signal.throwIfAborted();
      if (after.size !== stat.size)
        throw new ToolError("diff input changed while reading");
    } finally { await handle.release(); }
  }

  /** Sequential special-file admission without using its stat size as an EOF. */
  async *streamSource(path: string | BytePath): ByteSource {
    const { fs, signal } = this.context;
    const remaining = Math.min(this.limits.maxInputBytes, this.context.inputBudget?.maxBytes ?? Infinity) - this.inputBytes;
    let admitted = 0;
    for await (const chunk of this.chunks(readFuseFileStream(fs, path, { signal, chunkSize: 16384 }))) {
      admitted += chunk.length;
      if (admitted > remaining) throw new FsError("EFBIG", { syscall: "collectBytes", message: "output exceeds maxBytes" });
      for (let offset = 0; offset < chunk.length; offset += 16384) {
        signal.throwIfAborted();
        yield new Uint8Array(chunk.subarray(offset, offset + 16384));
      }
    }
  }

  /** Sequential stdin admission with owned bounded blocks for safe-fs staging. */
  async *stdinSource(): ByteSource {
    for await (const chunk of this.chunks(this.context.stdin)) {
      if (this.inputBytes > this.limits.maxInputBytes) throw new ToolError("input byte limit exceeded");
      for (let offset = 0; offset < chunk.length; offset += 16384) {
        this.context.signal.throwIfAborted();
        yield new Uint8Array(chunk.subarray(offset, offset + 16384));
      }
    }
  }

  private async *chunks(source: ByteSource): ByteSource {
    for await (const chunk of readBytes(source, this.context.signal)) {
      this.step();
      { const c = this.checkpoint(); if (c) await c; }
      this.input(chunk.byteLength);
      yield chunk;
    }
  }

  private input(bytes: number): void {
    const total = this.inputBytes + bytes;
    this.context.inputBudget?.check(total);
    this.inputBytes = total;
  }

  output(text: string, encoding: "utf8" | "latin1" = "utf8"): void {
    this.outputLength(byteLength(text, encoding));
  }

  outputLength(bytes: number): void {
    this.outputBytes += bytes;
    if (this.outputBytes > this.limits.maxOutputBytes) throw new ToolError("output byte limit exceeded");
  }

  equal(left: string | undefined, right: string | undefined): boolean {
    this.step(1 + Math.max(left?.length ?? 0, right?.length ?? 0));
    return left === right;
  }
}

export async function host<Result>(context: CommandContext, operation: () => Promise<Result>): Promise<Result> {
  context.signal.throwIfAborted();
  return new Promise<Result>((resolve, reject) => {
    const abort = () => reject(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => {
      context.signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => context.signal.removeEventListener("abort", abort));
  });
}

export async function inspect(budget: Budget, path: string | BytePath, symlinks: "reject" | "follow" | "compare" = "reject"): Promise<FuseStat | undefined> {
  const context = budget.context;
  const absolute = diffPathKey(absoluteDiffPath(context, path));
  const parts = absolute.split("/").filter(Boolean);
  let current = "";
  for (let index = -1; index < parts.length; index++) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    if (index >= 0) current += `/${parts[index]!}`;
    let entry: ResolvedFusePath;
    try { entry = await resolveFusePath(context.fs, new BytePath(encodeBytes(current || "/", "latin1")), { signal: context.signal, followFinal: false }); }
    catch (error) { if (isFsError(error, "ENOENT")) return undefined; throw error; }
    if (entry.attr.type === "symlink") {
      if (symlinks === "reject") { await entry.forget(); throw new ToolError(`symlink paths are unsupported: ${current}`); }
      if (symlinks === "follow" || index < parts.length - 1) {
        await entry.forget();
        entry = await resolveFusePath(context.fs, new BytePath(encodeBytes(current || "/", "latin1")), { signal: context.signal });
      }
    }
    await budget.inspected.get(current || "/")?.forget();
    budget.inspected.set(current || "/", entry);
    const stat = entry.attr;
    if (index < parts.length - 1 && stat.type !== "directory") throw new ToolError(`not a directory: ${current}`);
    if (index === parts.length - 1) return stat;
  }
  return undefined;
}

export function integer(value: string, name: string): number {
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) throw new ToolError(`invalid ${name}: ${value}`);
  return Number(value);
}

export function definition(name: string, options: DiffPatchOptions, run: (context: CommandContext, budget: Budget) => Promise<number>): CommandDefinition {
  return {
    name,
    async execute(context) {
      context.signal.throwIfAborted();
      let budget: Budget | undefined;
      try {
        budget = new Budget(context, options);
        return { exitCode: await run(budget.context, budget) };
      }
      catch (error) {
        context.signal.throwIfAborted();
        const message = publicDiagnosticMessage(error, context.onInternalError);
        await writeDiagnostic(context.stderr, `${name}: ${message.slice(0, 1000)}${message.length > 1000 ? "…" : ""}\n`, context.signal);
        return { exitCode: error instanceof ToolError ? error.exitCode : 2 };
      } finally { await budget?.close(); }
    },
  };
}

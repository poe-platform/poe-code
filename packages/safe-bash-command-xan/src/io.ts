import type { CommandContext } from "safe-bash-contracts/command";
import { readFuseFileStream, statFusePath, type FuseStat } from "safe-bash-contracts/filesystem";
import { openFileOutput } from "safe-bash-contracts/filesystem-output";
import { FsError } from "safe-bash-contracts/errors";
import { readBytes, type ByteSource } from "safe-bash-contracts/io";
import { createOutputOperation, type OutputOperation } from "safe-bash-contracts/output";
import { resolvePath } from "safe-bash-contracts/path";
import { compareObservedEntries } from "safe-bash-contracts/filesystem-identity";
import type { Arguments } from "./argv.js";
import { inferDelimiter } from "./argv.js";
import { Budget, Bytes, XanError } from "./budget.js";
import { adjacentInput, decompress, inputFormat } from "./input-formats.js";
import { Scanner } from "./csv.js";

export class EscapingFailure { constructor(readonly reason: unknown) {} }
export async function observe<Value>(start: () => Value | PromiseLike<Value>, signal: AbortSignal): Promise<Value> {
  signal.throwIfAborted();
  return new Promise<Value>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      Promise.resolve(start()).then(value => { signal.removeEventListener("abort", abort); resolve(value); }, error => { signal.removeEventListener("abort", abort); reject(error); });
    } catch (error) { signal.removeEventListener("abort", abort); reject(error); }
  });
}
export class InputScope {
  private readonly scanners = new Set<Scanner>();
  private readonly resources: (() => void | Promise<void>)[] = [];
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private closed = false;
  private closing?: Promise<void>;
  readonly close = (): Promise<void> => {
    if (this.closing) return this.closing;
    this.closed = true;
    this.controller.abort(new Error("xan input scope closed"));
    this.closing = Promise.resolve().then(async () => {
      const outcomes = await Promise.allSettled([...this.scanners].map(scanner => scanner.close()).concat(this.resources.map(async close => close())));
      const failures = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected").map(outcome => outcome.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "xan input cleanup failed");
    });
    return this.closing;
  };
  constructor(readonly context: CommandContext, readonly budget: Budget) {
    this.signal = AbortSignal.any([budget.signal, this.controller.signal]);
    context.registerCleanup?.(this.close);
  }
  own(close: () => void | Promise<void>): void {
    if (this.closed) throw new Error("xan input admission closed");
    this.resources.push(close);
  }
  private manage(source: ByteSource): ByteSource {
    let iterator: AsyncIterator<Uint8Array> | undefined;
    let finished = false;
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      closing ??= Promise.resolve().then(async () => {
        const resource = finished ? undefined : iterator;
        finished = true;
        await resource?.return?.();
      });
      return closing;
    };
    this.own(close);
    return { [Symbol.asyncIterator]: () => ({
      next: async () => {
        this.signal.throwIfAborted();
        if (this.closed || finished) return { done: true, value: undefined };
        iterator ??= source[Symbol.asyncIterator]();
        const next = await iterator.next();
        if (next.done) finished = true;
        this.signal.throwIfAborted();
        if (this.closed) return { done: true, value: undefined };
        return next;
      },
      return: async () => { await close(); return { done: true, value: undefined }; },
    }) };
  }
  open(path: string, args: Arguments): Scanner {
    this.budget.check();
    if (this.closed) throw new Error("xan input admission closed");
    let source: ByteSource;
    if (path === "-") {
      const borrowed = this.context.stdin;
      source = { [Symbol.asyncIterator]() {
        const iterator = borrowed[Symbol.asyncIterator]();
        return { next: () => iterator.next() };
      } };
    } else {
      source = this.manage(readFuseFileStream(this.context.fs, resolvePath(this.context.cwd, path), { signal: this.signal }));
    }
    source = decompress(source, path, this.budget);
    if (args.command !== "from") source = adjacentInput(source, inputFormat(path), this.budget);
    this.budget.hold(32);
    const scanner = new Scanner(source, args.delimiter ?? inferDelimiter(path), args.command, this.budget, this.signal, args.command !== "from" && ["cdx", "jsonl", "ndjson"].includes(inputFormat(path)) ? 0 : 34);
    this.scanners.add(scanner);
    this.own(() => { this.budget.release(32); });
    return scanner;
  }
  async expression(input: string | ByteSource): Promise<string> {
    if (this.closed) throw new Error("xan input admission closed");
    if (typeof input === "string" && (!input || input.includes("\0"))) throw new XanError("invalid expression path");
    const bytes = new Bytes(this.budget);
    this.own(() => bytes.free());
    const source = typeof input === "string"
      ? this.manage(readFuseFileStream(this.context.fs, resolvePath(this.context.cwd, input), { signal: this.signal }))
      : { [Symbol.asyncIterator]() {
        const iterator = input[Symbol.asyncIterator]();
        return { next: () => iterator.next() };
      } };
    for await (const chunk of readBytes(source, this.signal)) {
      this.budget.add("maxChunks", 1);
      this.budget.bound("maxChunkBytes", chunk.length);
      this.budget.add("maxInputBytes", chunk.length);
      this.budget.bound("maxSelectorBytes", bytes.length + chunk.length);
      for (const byte of chunk) { { const p = bytes.push(byte); if (p) await p; } { const c = this.budget.checkpoint(); if (c) await c; } }
    }
    this.budget.hold(bytes.length * 2);
    const textBytes = bytes.length * 2;
    this.own(() => this.budget.release(textBytes));
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes.view()); }
    catch { throw new XanError("expression file is not valid UTF-8"); }
  }
}
export interface Destination { readonly path: string; readonly flag: "w" | "wx" }
export async function preflight(context: CommandContext, args: Arguments, budget: Budget): Promise<Destination | undefined> {
  if (!args.output) return undefined;
  const fs = context.fs;
  const options = { signal: budget.signal };
  const inputs: { path: string; stat: FuseStat }[] = [];
  const sources = [...args.inputs, ...(args.command === "search" ? [args.options?.get("patterns"), args.options?.get("pattern-file")].filter((path): path is string => path !== undefined) : [])];
  for (const input of sources) {
    if (input === "-") continue;
    const path = resolvePath(context.cwd, input);
    if (path === args.output) throw new FsError("EINVAL", { path, message: "input and output are the same file" });
    await observe(() => statFusePath(fs, path, { ...options, followFinal: false }), budget.signal);
    const stat = await observe(() => statFusePath(fs, path, options), budget.signal);
    if (stat.type !== "file") throw new FsError("EINVAL", { path, message: "input must be a regular file" });
    inputs.push({ path, stat });
  }
  let entry: FuseStat;
  try { entry = await observe(() => statFusePath(fs, args.output!, { ...options, followFinal: false }), budget.signal); }
  catch (error) {
    budget.check();
    if (error instanceof FsError && error.code === "ENOENT") return { path: args.output, flag: "wx" };
    throw error;
  }
  let destination: FuseStat;
  try { destination = await observe(() => statFusePath(fs, args.output!, options), budget.signal); }
  catch (error) {
    budget.check();
    if (entry.type === "symlink" && error instanceof FsError && error.code === "ENOENT") throw new FsError("ENOTSUP", { path: args.output, message: "dangling output symlink is unsupported" });
    throw error;
  }
  if (destination.type !== "file") throw new FsError("EINVAL", { path: args.output, message: "output must be a regular file" });
  if (sources.includes("-")) throw new FsError("ENOTSUP", { path: args.output, message: "cannot prove borrowed stdin distinct from existing output" });
  for (const input of inputs) {
    const relation = await observe(() => compareObservedEntries(fs, input.path, fs, args.output!, options), budget.signal);
    if (relation !== "distinct") throw new FsError(relation === "same" ? "EINVAL" : "ENOTSUP", { path: args.output, message: relation === "same" ? "input and output are the same file" : "input/output identity is unknown" });
  }
  return { path: args.output, flag: "w" };
}
export function outputOperation(context: CommandContext, file: boolean): OutputOperation {
  return createOutputOperation(context, file ? { async write() { throw new Error("file operation has no stdout sink"); } } : context.stdout);
}
export function managedOutput(source: ByteSource, scope: InputScope, budget: Budget): ByteSource {
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closed = true;
    closing ??= Promise.resolve().then(async () => { await iterator?.return?.(); });
    return closing;
  };
  scope.own(close);
  return { [Symbol.asyncIterator]: () => ({
    next: async () => {
      budget.check();
      if (closed) return { done: true, value: undefined };
      iterator ??= source[Symbol.asyncIterator]();
      const next = await iterator.next();
      if (!next.done) for (let offset = 0; offset < next.value.length; offset += 4096) {
        budget.work(Math.min(4096, next.value.length - offset)); { const c = budget.checkpoint(); if (c) await c; }
      }
      return next;
    },
    return: async () => { await close(); return { done: true, value: undefined }; },
  }) };
}
export async function publish(context: CommandContext, destination: Destination | undefined, source: ByteSource, operation: OutputOperation, budget: Budget): Promise<void> {
  if (!destination) {
    for await (const chunk of source) {
      try { await operation.output.write(chunk); }
      catch (error) { throw new EscapingFailure(error); }
      budget.check();
    }
    return;
  }
  const output = await openFileOutput({ ...context, signal: operation.signal }, destination.path, { flag: destination.flag });
  try {
    for await (const chunk of source) {
      await output.sink.write(chunk);
      budget.check();
    }
    await output.finish();
  } catch (error) {
    await output.abort(error).catch(() => {});
    throw error;
  }
}

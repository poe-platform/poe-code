import { PublicDiagnostic } from "../diagnostics.js";
import { createOutputOperation, FsError, type ByteSource, type CommandContext, type FuseStat, type OutputOperation } from "../contracts/index.js";
import { monotonicNow, yieldTurn } from "../contracts/yield.js";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { shellValueBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { streamPath as pathOf, streamName } from "./stream-input.js";
import { concatenate, encoder, diagnostic, output, UsageError } from "./internal.js";

export interface TailFollowScheduler {
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const tailFollowScheduler: TailFollowScheduler = {
  now: monotonicNow,
  setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function parseTailFollow(arguments_: readonly ShellValue[]): { args: ShellValue[]; mode: "f" | "F" | undefined; idleMs: number | undefined; retry: boolean; sleepMs: number; maxUnchangedStats: number | undefined } {
  const args: ShellValue[] = [];
  let mode: "f" | "F" | undefined;
  let idleMs: number | undefined;
  let retry = false;
  let explicitRetry = false;
  let sleepMs = 100;
  let maxUnchangedStats: number | undefined;
  const sleep = (text: string | undefined) => {
    const seconds = !text || [...text].some(character => !(character >= "0" && character <= "9") && !".eE+-".includes(character)) ? NaN : Number(text);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds * 1000 > Number.MAX_SAFE_INTEGER) throw new UsageError(`invalid number of seconds: '${text ?? ""}'`);
    return seconds * 1000;
  };
  let ended = false;
  for (let index = 0; index < arguments_.length; index++) {
    const argumentValue = arguments_[index]!;
    const argument = shellValueText(argumentValue);
    if (ended || argument === "-" || !argument.startsWith("-")) { args.push(argumentValue); continue; }
    if (argument === "--") { ended = true; args.push(argumentValue); continue; }
    if (argument === "--follow" || argument.startsWith("--follow=")) {
      const method = argument === "--follow" ? "descriptor" : argument.slice(9);
      if (method !== "descriptor" && method !== "name") throw new UsageError(`invalid argument '${method}' for 'follow'`);
      mode = method === "name" ? "F" : "f";
      if (method === "descriptor") retry = explicitRetry;
    } else if (argument === "--retry") { retry = true; explicitRetry = true; }
    else if (argument === "--sleep-interval" || argument.startsWith("--sleep-interval=")) {
      sleepMs = sleep(argument === "--sleep-interval" ? shellValueText(arguments_[++index] ?? "") : argument.slice(17));
    } else if (argument === "--max-unchanged-stats" || argument.startsWith("--max-unchanged-stats=")) {
      const text = argument === "--max-unchanged-stats" ? shellValueText(arguments_[++index] ?? "") : argument.slice(22);
      if (!text || [...text].some(digit => digit < "0" || digit > "9") || !Number.isSafeInteger(Number(text))) throw new UsageError(`invalid maximum number of unchanged stats: '${text ?? ""}'`);
      maxUnchangedStats = Number(text);
    } else if (argument === "--max-idle" || argument.startsWith("--max-idle=")) {
      const text = argument === "--max-idle" ? shellValueText(arguments_[++index] ?? "") : argument.slice(11);
      if (text === undefined || !/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/u.test(text)) throw new UsageError("max-idle must be nonnegative decimal seconds");
      const [whole = "", fraction = ""] = text.split(".");
      if (fraction.slice(3).split("").some(digit => digit !== "0")) throw new UsageError("max-idle must resolve to integer milliseconds");
      const milliseconds = BigInt(whole || "0") * 1000n + BigInt(fraction.slice(0, 3).padEnd(3, "0"));
      if (milliseconds > BigInt(Number.MAX_SAFE_INTEGER)) throw new UsageError("max-idle exceeds safe milliseconds");
      idleMs = Number(milliseconds);
    } else if (argument.startsWith("--")) {
      args.push(argumentValue);
      if ((argument === "--lines" || argument === "--bytes") && index + 1 < arguments_.length) args.push(arguments_[++index]!);
    } else {
      let kept = "-";
      for (let offset = 1; offset < argument.length; offset++) {
        const flag = argument[offset]!;
        if (flag === "f" || flag === "F") { mode = flag; retry = flag === "F" || explicitRetry; }
        else if (flag === "s") {
          sleepMs = sleep(offset + 1 === argument.length ? shellValueText(arguments_[++index] ?? "") : argument.slice(offset + 1));
          break;
        }
        else {
          kept += flag;
          if (flag === "n" || flag === "c") {
            kept += argument.slice(offset + 1);
            if (offset + 1 === argument.length && index + 1 < arguments_.length) {
              args.push(kept, arguments_[++index]!);
              kept = "-";
            }
            break;
          }
        }
      }
      if (kept !== "-") args.push(kept);
    }
  }
  if (idleMs !== undefined && mode === undefined) throw new UsageError("max-idle requires -f or -F");
  return { args, mode, idleMs, retry, sleepMs, maxUnchangedStats };
}

interface Reader {
  readonly handle: Awaited<ReturnType<typeof openFuseFile>>;
  closing?: Promise<void>;
}

interface FollowEntry {
  readonly name: ShellValue;
  reader: Reader | undefined;
  offset: bigint;
  error: string | undefined;
  active: boolean;
  unchanged: number;
}

interface FollowSelection {
  readonly names: readonly ShellValue[];
  readonly mode: "f" | "F";
  readonly idleMs: number | undefined;
  readonly retry: boolean;
  readonly sleepMs: number;
  readonly maxUnchangedStats: number | undefined;
  readonly count: number;
  readonly bytes: boolean;
  readonly positive: boolean;
  readonly headers: boolean;
}

const idleExpired = Symbol("tail idle expired");

class FollowSession {
  readonly operation: OutputOperation;
  readonly context: CommandContext;
  readonly readers = new Set<Reader>();
  readonly pending = new Set<Promise<void>>();
  readonly waiting = new Set<() => void>();
  readonly failures: unknown[] = [];
  accepting = true;
  opening = 0;
  closeFailed = false;
  private drain: Promise<void> | undefined;
  private stdin: { iterator: AsyncIterator<Uint8Array>; finished: boolean; closing?: Promise<void> } | undefined;

  constructor(readonly caller: CommandContext, readonly cap: number, readonly scheduler: TailFollowScheduler) {
    this.operation = createOutputOperation(caller, caller.stdout);
    this.context = { ...caller, stdout: this.operation.output, signal: this.operation.signal };
    this.operation.registerCleanup(() => this.close());
  }

  assertOpen(): void {
    this.caller.signal.throwIfAborted();
    this.operation.signal.throwIfAborted();
    if (!this.accepting || this.closeFailed) throw new Error("Tail follow admission is closed");
  }

  wait<Value>(pending: Promise<Value> | undefined, milliseconds?: number): Promise<Value | typeof idleExpired> {
    this.assertOpen();
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: unknown;
      let armed = false;
      const finish = (outcome: { value: Value | typeof idleExpired } | { reason: unknown }) => {
        if (settled) return;
        settled = true;
        this.waiting.delete(cancel);
        this.operation.signal.removeEventListener("abort", cancel);
        try { if (armed) this.scheduler.clearTimeout(timer); }
        catch (reason) { this.failures.push(reason); if (!("reason" in outcome)) outcome = { reason }; }
        if ("reason" in outcome) reject(outcome.reason);
        else resolve(outcome.value);
      };
      const cancel = () => finish({ reason: this.operation.signal.aborted ? this.operation.signal.reason : new PublicDiagnostic("Tail follow is closed") });
      this.waiting.add(cancel);
      this.operation.signal.addEventListener("abort", cancel, { once: true });
      pending?.then(value => finish({ value }), reason => finish({ reason }));
      if (milliseconds !== undefined) {
        try {
          timer = this.scheduler.setTimeout(() => finish({ value: idleExpired }), Math.min(2_147_483_647, Math.max(0, milliseconds)));
          armed = true;
        } catch (reason) { finish({ reason }); }
      }
      if (this.operation.signal.aborted || !this.accepting) cancel();
    });
  }

  async work<Value>(start: () => Promise<Value>): Promise<Value> {
    this.assertOpen();
    const pending = Promise.resolve().then(() => { this.assertOpen(); return start(); });
    const settled = pending.then(() => {}, () => {});
    this.pending.add(settled);
    void settled.then(() => { this.pending.delete(settled); });
    return await this.wait(pending) as Value;
  }

  async open(name: ShellValue): Promise<Reader> {
    this.assertOpen();
    if (this.readers.size + this.opening >= this.cap) throw new FsError("EMFILE", { message: "maxTailFollowHandles exhausted" });
    this.opening++;
    try {
      return await this.work(async () => {
        const path = pathOf(this.context, name);
        const handle = await openFuseFile(this.caller.fs, path, { flag:"r", signal: this.operation.signal });
        const reader = { handle };
        this.readers.add(reader);
        if (!this.accepting || this.operation.signal.aborted) { await this.release(reader); this.assertOpen(); }
        return reader;
      });
    } finally { this.opening--; }
  }

  release(reader: Reader): Promise<void> {
    reader.closing ??= Promise.resolve().then(() => reader.handle.release()).then(() => {
      this.readers.delete(reader);
    }, reason => {
      this.closeFailed = true;
      this.failures.push(reason);
      throw reason;
    });
    void reader.closing.catch(() => {});
    return reader.closing;
  }

  async stat(reader: Reader): Promise<FuseStat> {
    const stat = await this.work(() => this.caller.fs.getattr(reader.handle.ino, reader.handle.fh, { signal: this.operation.signal }));
    if (stat.type !== "file") throw new FsError("EISDIR");
    if (stat.size < 0n) throw new FsError("EIO", { message: "invalid retained file size" });
    return stat;
  }

  async read(reader: Reader, offset: bigint, end: bigint): Promise<Uint8Array> {
    const remaining=end-offset;
    const maximum=remaining<65536n?Number(remaining):65536;
    const chunk = await this.work(() => this.caller.fs.read(reader.handle.ino, reader.handle.fh, offset, maximum, { signal: this.operation.signal }));
    if (!(chunk instanceof Uint8Array) || chunk.byteLength > maximum) throw new FsError("EIO", { message: "invalid retained read result" });
    return chunk;
  }

  closeInput(): Promise<void> {
    const stdin = this.stdin;
    if (!stdin) return Promise.resolve();
    stdin.closing ??= Promise.resolve().then(async () => { if (!stdin.finished) await stdin.iterator.return?.(); }).catch(reason => {
      this.failures.push(reason);
      throw reason;
    });
    void stdin.closing.catch(() => {});
    return stdin.closing;
  }

  async *input(idleMs: number | undefined): ByteSource {
    this.assertOpen();
    const stdin = { iterator: this.caller.stdin[Symbol.asyncIterator](), finished: false };
    this.stdin = stdin;
    let deadline = idleMs === undefined ? undefined : this.scheduler.now() + idleMs;
    let failed = false;
    try {
      while (true) {
        const pending = Promise.resolve().then(() => { this.assertOpen(); return stdin.iterator.next(); });
        const result = await this.wait(pending, deadline === undefined ? undefined : Math.max(0, deadline - this.scheduler.now()));
        if (result === idleExpired) break;
        if (result.done) { stdin.finished = true; break; }
        if (!(result.value instanceof Uint8Array)) throw new TypeError("Shell stdin must yield Uint8Array");
        yield result.value;
        if (result.value.byteLength && idleMs !== undefined) deadline = this.scheduler.now() + idleMs;
        await yieldTurn(this.caller.signal);
      }
    } catch (reason) {
      failed = true;
      throw reason;
    } finally {
      await this.closeInput().catch(reason => { if (!failed) throw reason; });
    }
  }

  close(): Promise<void> {
    if (!this.drain) {
      this.accepting = false;
      for (const cancel of this.waiting) cancel();
      this.drain = Promise.resolve().then(async () => {
        await Promise.allSettled([...this.pending, ...[...this.readers].map(reader => this.release(reader)), this.closeInput()]);
        if (this.failures.length === 1) throw this.failures[0];
        if (this.failures.length) throw new AggregateError(this.failures, "Tail follow cleanup failed");
      });
    }
    return this.drain;
  }
}

class FollowReadError {
  constructor(readonly reason: unknown) {}
}

export async function followTail(
  caller: CommandContext,
  selection: FollowSelection,
  cap: number,
  select: (context: CommandContext, source: ByteSource) => Promise<void>,
  scheduler: TailFollowScheduler = tailFollowScheduler,
): Promise<{ exitCode: number }> {
  const named = selection.names.filter(name => shellValueText(name) !== "-").length;
  if (named + Number(selection.mode === "F" && named > 0) > cap) throw new UsageError(`maxTailFollowHandles exceeded (limit ${cap})`);
  if (selection.mode === "F" && selection.names.some(name => shellValueText(name) === "-")) throw new FsError("ENOTSUP", { message: "cannot follow standard input by name" });
  const session = new FollowSession(caller, cap, scheduler);
  const context = session.context;
  const entries: FollowEntry[] = selection.names.map(name => ({ name, reader: undefined, offset: 0n, error: undefined, active: shellValueText(name) !== "-", unchanged: 0 }));
  let lastHeader: FollowEntry | undefined;
  let exitCode = 0;
  let primary: { reason: unknown } | undefined;
  let acknowledged = scheduler.now();
  const header = async (entry: FollowEntry) => {
    if (selection.headers && lastHeader !== entry) {
      await output(context, concatenate([encoder.encode(`${lastHeader ? "\n" : ""}==> `), shellValueBytes(shellValueText(entry.name) === "-" ? "standard input" : entry.name), encoder.encode(" <==\n")]));
      lastHeader = entry;
    }
  };
  const failure = async (entry: FollowEntry, reason: unknown, initial: boolean) => {
    session.assertOpen();
    if (!(reason instanceof FsError) || !["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EISDIR"].includes(reason.code)) throw reason;
    if (initial) exitCode = 1;
    if (initial && reason.code === "EISDIR" || !initial && reason.code === "EACCES" && entry.reader) await header(entry);
    if (entry.error !== reason.code) await diagnostic(context, new PublicDiagnostic(`${streamName(entry.name)}: ${reason.message}`));
    entry.error = reason.code;
    const opened = entry.reader !== undefined;
    if (entry.reader) { await session.release(entry.reader); entry.reader = undefined; }
    if (selection.mode === "f" && opened || !selection.retry) { entry.active = false; exitCode = 1; }
  };
  const acquire = async (entry: FollowEntry, initial: boolean): Promise<FuseStat | undefined> => {
    let candidate: Reader | undefined;
    let stat: FuseStat;
    try {
      candidate = await session.open(entry.name);
      stat = candidate.handle.attr;
      if (stat.type !== "file") throw new FsError("EISDIR");
      if (stat.size < 0n) throw new FsError("EIO", { message: "invalid retained file size" });
    } catch (reason) {
      if (candidate) {
        try { await session.release(candidate); }
        catch { throw reason; }
      }
      await failure(entry, reason, initial);
      return undefined;
    }
    if (entry.reader && entry.reader.handle.ino === candidate.handle.ino) {
      await session.release(candidate);
      return stat;
    }
    const replaced = entry.reader !== undefined;
    if (entry.reader) await session.release(entry.reader);
    entry.reader = candidate;
    entry.offset = 0n;
    if (!initial) {
      const message = replaced ? "has been replaced; following new file" : entry.error === "ENOENT" ? "has appeared; following new file" : "has become accessible";
      await diagnostic(context, new PublicDiagnostic(`'${streamName(entry.name)}' ${message}`));
    }
    entry.error = undefined;
    return stat;
  };
  try {
    if (selection.retry && selection.mode === "f") await diagnostic(context, new PublicDiagnostic("warning: --retry only effective for the initial open"));
    for (const entry of entries) {
      if (shellValueText(entry.name) === "-") {
        await header(entry);
        await select(context, session.input(selection.idleMs));
        continue;
      }
      const stat = await acquire(entry, true);
      if (!stat) {
        if (entry.error === "EISDIR" && selection.positive && !selection.bytes) break;
        continue;
      }
      await header(entry);
      if (!selection.positive && selection.count === 0) entry.offset = stat.size;
      else {
        if (selection.bytes && !selection.positive) entry.offset = stat.size > BigInt(selection.count) ? stat.size - BigInt(selection.count) : 0n;
        const source = (async function* (): ByteSource {
          while (entry.offset < stat.size) {
            let chunk: Uint8Array;
            try { chunk = await session.read(entry.reader!, entry.offset, stat.size); }
            catch (reason) { throw new FollowReadError(reason); }
            if (!chunk.byteLength) break;
            yield chunk;
            entry.offset += BigInt(chunk.byteLength);
            await yieldTurn(caller.signal);
          }
        })();
        try { await select(context, source); }
        catch (reason) {
          if (!(reason instanceof FollowReadError)) throw reason;
          await failure(entry, reason.reason, true);
        }
        if (selection.bytes && selection.positive) entry.offset = entry.offset > BigInt(selection.count - 1) ? entry.offset : BigInt(selection.count - 1);
      }
    }
    acknowledged = scheduler.now();
    if (selection.idleMs !== 0 && !(selection.positive && !selection.bytes && entries.some(entry => entry.error === "EISDIR"))) {
      while (entries.some(entry => entry.active)) {
        session.assertOpen();
        if (selection.idleMs !== undefined && scheduler.now() - acknowledged >= selection.idleMs) break;
        const round: { entry: FollowEntry; end: bigint }[] = [];
        for (const entry of entries) {
          if (!entry.active) continue;
          let stat: FuseStat | undefined;
          if (!entry.reader || selection.mode === "F" && selection.maxUnchangedStats === undefined) stat = await acquire(entry, false);
          else {
            try { stat = await session.stat(entry.reader!); }
            catch (reason) { await failure(entry, reason, false); }
            if (stat && selection.mode === "F" && selection.maxUnchangedStats !== undefined) {
              entry.unchanged = stat.size === entry.offset ? entry.unchanged + 1 : 0;
              if (entry.unchanged >= selection.maxUnchangedStats) {
                entry.unchanged = 0;
                stat = await acquire(entry, false);
              }
            }
          }
          if (!stat) continue;
          if (stat.size < entry.offset) {
            await diagnostic(context, new PublicDiagnostic(`${streamName(entry.name)}: file truncated`));
            entry.offset = 0n;
          }
          if (stat.size > entry.offset) round.push({ entry, end: stat.size });
        }
        let progressed = false;
        while (round.some(item => item.entry.reader && item.entry.offset < item.end)) {
          for (const item of round) {
            const { entry } = item;
            if (!entry.reader || entry.offset >= item.end) continue;
            let chunk: Uint8Array;
            try { chunk = await session.read(entry.reader, entry.offset, item.end); }
            catch (reason) { await failure(entry, reason, false); item.end = entry.offset; continue; }
            if (!chunk.byteLength) { item.end = entry.offset; continue; }
            await header(entry);
            await output(context, chunk);
            entry.offset += BigInt(chunk.byteLength);
            acknowledged = scheduler.now();
            progressed = true;
            await yieldTurn(caller.signal);
          }
        }
        await yieldTurn(caller.signal);
        if (!progressed && entries.some(entry => entry.active)) {
          const remaining = selection.idleMs === undefined ? selection.sleepMs : Math.min(selection.sleepMs, selection.idleMs - (scheduler.now() - acknowledged));
          if (selection.idleMs !== undefined && scheduler.now() - acknowledged >= selection.idleMs) break;
          await session.wait<void>(undefined, remaining);
        }
      }
    }
  } catch (reason) { primary = { reason }; }
  finally {
    try { await session.operation.close(); }
    catch (reason) { primary ??= { reason }; }
  }
  caller.signal.throwIfAborted();
  if (primary) {
    if (session.operation.signal.aborted && session.operation.signal.reason instanceof FsError && session.operation.signal.reason.code === "EPIPE") return { exitCode: 141 };
    throw primary.reason;
  }
  return { exitCode };
}

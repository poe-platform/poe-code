import { createBytePipe, type BytePipe, type CommandContext } from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { Budget, ProgramError, bytes } from "safe-bash-io-engine/commands/text-programs/shared";
import { Reader } from "./awk-reader.js";
import { AwkRetention } from "./awk-retention.js";

interface CommandPipe {
  readonly channel: BytePipe;
  readonly input?: BytePipe;
  toClosed?: boolean;
  fromClosed?: boolean;
  readonly abort: AbortController;
  readonly done: Promise<{ status: number } | { error: unknown }>;
  readonly reader?: Reader;
  closing?: Promise<number>;
}

/** Invocation-owned virtual shell children with bounded, backpressured streams. */
export class AwkPipes {
  private readonly reads = new Map<string, CommandPipe>();
  private readonly writes = new Map<string, CommandPipe>();
  private readonly coprocesses = new Map<string, CommandPipe>();
  private cleanup: Promise<void> | undefined;

  constructor(private readonly context: CommandContext, private readonly budget: Budget, private readonly retention: AwkRetention, private readonly beforeRead?: () => void | Promise<void>) {
    context.registerCleanup?.(() => this.closeAll(true));
  }

  private open(command: string, reading: boolean, coprocess = false): CommandPipe {
    if (this.cleanup) throw new ProgramError("awk pipes are closed");
    const map = coprocess ? this.coprocesses : reading ? this.reads : this.writes;
    const existing = map.get(command);
    if (existing) return existing;
    if (!this.context.invoke) throw new ProgramError("command pipes require virtual command invocation");
    if (!command) throw new ProgramError("empty pipe command");
    if (this.reads.size + this.writes.size + this.coprocesses.size >= (this.budget.options.maxGetlineFiles ?? Infinity)) throw new ProgramError("awk open-pipe limit exceeded");
    this.budget.check(command);
    const size = shellValueByteLength(command);
    this.retention.admit(0, size);
    const abort = new AbortController();
    const signal = AbortSignal.any([this.context.signal, abort.signal]);
    const channel = createBytePipe({ highWaterMark: 1, signal });
    const input = coprocess ? createBytePipe({ highWaterMark: 1, signal }) : undefined;
    const invoke = this.context.invoke;
    const done = Promise.resolve().then(() => invoke("sh", ["-c", command], {
      signal, stdin: input ? input.endpoints!.read.readable : reading ? this.context.stdin : channel.endpoints!.read.readable,
      stdout: reading || coprocess ? { write: async chunk => {
        this.retention.admit(0, chunk.byteLength);
        try { await channel.writable.write(chunk); }
        finally { this.retention.release(chunk.byteLength); }
      } } : this.context.stdout, stderr: this.context.stderr,
    })).then(async result => {
      if (reading || coprocess) await channel.close();
      else await channel.endpoints?.read.close();
      await input?.endpoints!.read.close();
      return { status: result.exitCode };
    }).catch(async error => {
      await channel.abort(error);
      await input?.abort(error);
      return { error };
    });
    const pipe: CommandPipe = { channel, ...(input ? { input } : {}), abort, done, ...(reading || coprocess ? { reader: new Reader(channel.endpoints!.read.readable, this.budget, this.retention, this.beforeRead) } : {}) };
    map.set(command, pipe);
    return pipe;
  }

  async read(command: string, separator: string, ignoreCase = false, coprocess = false): Promise<{ record: string; terminator: string } | undefined> {
    const pipe = this.open(command, true, coprocess);
    if (pipe.fromClosed) throw new ProgramError("getline: attempt to read from closed read end of two-way pipe");
    const record = await pipe.reader!.read(separator, ignoreCase);
    return record === undefined ? undefined : { record, terminator: pipe.reader!.terminator };
  }

  async write(command: string, output: string, coprocess = false): Promise<void> {
    const pipe = this.open(command, false, coprocess);
    if (pipe.toClosed) throw new ProgramError("print: attempt to write to closed write end of two-way pipe");
    this.budget.step(output.length);
    this.retention.admit(0, output.length);
    try { await (pipe.input ?? pipe.channel).writable.write(bytes(output)); }
    finally { this.retention.release(output.length); }
  }

  async close(command: string, direction?: "to" | "from"): Promise<number | undefined> {
    let status: number | undefined;
    for (const map of [this.reads, this.writes, this.coprocesses]) {
      const pipe = map.get(command);
      if (!pipe) continue;
      if (pipe.closing) {
        status = await pipe.closing;
        if (!map.has(command)) continue;
      }
      if (!pipe.closing && !pipe.abort.signal.aborted && !this.context.signal.aborted) await this.beforeRead?.();
      status = await (pipe.closing ??= this.finish(pipe, pipe.input ? direction : undefined).finally(() => {
        delete pipe.closing;
        if (!pipe.input || pipe.toClosed && pipe.fromClosed) {
          map.delete(command);
          this.retention.release(shellValueByteLength(command));
        }
      }));
    }
    return status;
  }

  flush(command: string): number | undefined {
    const pipe = this.writes.get(command) ?? this.coprocesses.get(command);
    if (!pipe) return undefined;
    // Writes reach the channel immediately; a closed write end cannot flush.
    return pipe.closing || pipe.toClosed ? -1 : 0;
  }

  private async finish(pipe: CommandPipe, direction?: "to" | "from"): Promise<number> {
    const closing: Promise<void>[] = [];
    if (pipe.input && direction !== "from") {
      pipe.toClosed = true;
      closing.push(pipe.input.close());
    }
    if (!pipe.input || direction !== "to") {
      if (pipe.reader) {
        pipe.fromClosed = true;
        closing.push(pipe.channel.endpoints!.read.close(), pipe.reader.close());
      } else closing.push(pipe.channel.close());
    }
    const results = await Promise.allSettled(closing);
    const failure = results.find(result => result.status === "rejected");
    if (pipe.input && direction === "to") {
      if (failure && !pipe.abort.signal.aborted) throw failure.reason;
      return 0;
    }
    const result = await pipe.done;
    if (failure && !pipe.abort.signal.aborted) throw failure.reason;
    if ("error" in result) {
      if (!pipe.abort.signal.aborted) throw result.error;
      return -1;
    }
    return result.status;
  }

  closeAll(cancel = false): Promise<void> {
    if (cancel) for (const pipe of [...this.reads.values(), ...this.writes.values(), ...this.coprocesses.values()]) pipe.abort.abort();
    return this.cleanup ??= (async () => {
      const results = await Promise.allSettled([...new Set([...this.reads.keys(), ...this.writes.keys(), ...this.coprocesses.keys()])].map(command => this.close(command)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    })();
  }
}

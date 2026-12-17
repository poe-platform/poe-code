import { createBytePipe, type ByteSink, type CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { quoteShellOperand, writeDiagnostic } from "safe-bash-contracts/escaping";
import { bytesFrom } from "safe-bash-byte-engine";
import { interruptible, type Cursor } from "./io.js";
import type { Names } from "./names.js";
import type { SplitArguments } from "./options.js";
import type { Outputs } from "./outputs.js";

export async function roundRobin(context: CommandContext, args: SplitArguments, cursor: Cursor, outputs: Outputs, names: Names, controller: AbortController): Promise<number> {
  const { budget } = cursor;
  const { signal, limits } = budget;
  const destinations: (ByteSink & { close(): Promise<void> })[] = [];
  const filters: Promise<void>[] = [];
  let filterStatus = 0;
  const destination = async (index: number) => {
    if (destinations[index]) return destinations[index];
    budget.check(destinations.length + 1, limits.maxFiles, "file");
    const name = names.next();
    if (args.verbose) {
      const line = bytesFrom(args.filter === undefined ? `creating file ${quoteShellOperand(name)}\n` : `executing with FILE=${quoteShellOperand(name)}\n`);
      budget.output(line.length);
      await context.stdout.write(line);
    }
    if (args.filter === undefined) {
      const output = await outputs.open(await outputs.prepare(name));
      destinations.push(output);
      return output;
    }
    // One backpressured write at a time; never queue whole records or inputs.
    const pipe = createBytePipe({ highWaterMark: 1, signal });
    const source = pipe.readable[Symbol.asyncIterator]();
    const done = interruptible(() => context.invoke!("sh", ["-c", args.filter!], {
      env: { ...context.env, FILE: name }, cwd: context.cwd, signal,
      stdin: { [Symbol.asyncIterator]: () => ({ next: () => source.next() }) },
      stdinIsDefault: false, stdout: context.stdout, stderr: context.stderr,
    }), signal).then(async result => {
      if (result.exitCode !== 0) {
        filterStatus ||= result.exitCode;
        throw new PublicDiagnostic(`filter exited with status ${result.exitCode}`);
      }
      // A successful filter may stop reading early. Drain its remaining piece.
      while (!(await source.next()).done) { /* discard */ }
    }).catch(error => { controller.abort(error); });
    filters.push(done);
    const output = { write: pipe.writable.write.bind(pipe.writable), close: () => pipe.close() };
    destinations.push(output);
    return output;
  };
  let index = 0n;
  let closed: PromiseSettledResult<void>[];
  try {
    while (true) {
      const bytes = await cursor.peek();
      if (!bytes.length) break;
      let start = 0;
      for (let offset = 0; offset < bytes.length; offset++) {
        const step = budget.step();
        if (step) await step;
        const endsRecord = bytes[offset] === args.separator;
        if (!endsRecord && offset + 1 !== bytes.length) continue;
        const count = offset + 1 - start;
        if (!args.selectedChunk || index === args.selectedChunk - 1n) {
          // Bound pipe copies even if stdin provides a single oversized chunk.
          for (let remaining = count; remaining > 0;) {
            const length = Math.min(remaining, 65536, limits.maxBufferBytes);
            budget.output(length);
            const chunk = cursor.take(length);
            await (args.selectedChunk ? context.stdout : await destination(Number(index))).write(chunk);
            remaining -= length;
          }
        } else cursor.take(count);
        start = offset + 1;
        if (endsRecord) index = (index + 1n) % args.size;
      }
    }
    if (!args.selectedChunk && !args.elideEmpty) {
      while (destinations.length < args.size) await destination(destinations.length);
    }
  } catch (error) {
    controller.abort(error);
    if (!filterStatus) throw error;
  } finally {
    closed = await Promise.allSettled(destinations.map(output => output.close()));
    await Promise.all(filters);
  }
  if (!filterStatus) {
    signal.throwIfAborted();
    for (const result of closed) if (result.status === "rejected") throw result.reason;
  }
  if (filterStatus) await writeDiagnostic(context.stderr, `split: filter exited with status ${filterStatus}\n`);
  return filterStatus;
}

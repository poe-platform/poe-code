import { FsError, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { outputFailure, type ByteSink } from "safe-bash-contracts/io";
import { Budget, HexdumpError, settings, type HexdumpCommandsOptions, type HexdumpLimits } from "./internal.js";
import { Lifecycle, Reader, fsDetail } from "./io.js";
import { parse, type Parsed } from "./options.js";
import { formatCustom } from "./custom.js";
import { formatBlock } from "./format.js";

async function dump(options: Parsed, lifecycle: Lifecycle, name: string): Promise<number> {
  if (options.count === 0) return 0;
  const { budget } = lifecycle;
  const blockSize = Math.max(options.formats.length ? 16 : 0, ...options.custom.map(format => format.size));
  if (blockSize === 0) return 0;
  budget.retain(blockSize * 2);
  const block = new Uint8Array(blockSize), previous = new Uint8Array(blockSize);
  let address = 0, used = 0, skip = options.skip, count = options.count;
  let hasPrevious = false, squeezed = false, exitCode = 0;
  let firstWrite = true, outBuf = "";
  let currentReader: Reader | undefined;
  const unlimitedFast = budget.limits.maxOutputBytes === Infinity && budget.limits.maxBufferedBytes === Infinity && budget.limits.maxWork === Infinity;
  const flushOut = async (): Promise<void> => {
    if (outBuf) {
      const chunk = outBuf;
      outBuf = "";
      await lifecycle.write(chunk);
    }
  };
  const writeOut = (text: string): void | Promise<void> => {
    if (!unlimitedFast || firstWrite || !currentReader?.hasBufferedBytes()) {
      firstWrite = false;
      return flushOut().then(() => lifecycle.write(text));
    }
    outBuf += text;
    if (outBuf.length >= 16384) return flushOut();
  };
  const emitAsync = async (): Promise<void> => {
    for (const format of options.ordered) {
      if (typeof format !== "string") {
        await writeOut(await formatCustom(format, block, used, address, false, budget));
        continue;
      }
      budget.charge(16);
      const cp = budget.checkpointWork();
      if (cp) { await flushOut(); await cp; }
      const w = writeOut(formatBlock(block, used, address, format));
      if (w) await w;
    }
    previous.set(block);
    hasPrevious = true;
    squeezed = false;
    address += used;
    used = 0;
  };
  const emit = (): void | Promise<void> => {
    let same = hasPrevious && used === blockSize;
    for (let index = 0; same && index < used; index++) if (block[index] !== previous[index]) same = false;
    budget.charge(used);
    if (!options.verbose && same) {
      let p: void | Promise<void> = undefined;
      if (!squeezed) p = writeOut("*\n");
      squeezed = true;
      address += used;
      used = 0;
      return p;
    }
    if (options.custom.length === 0 && options.formats.length === 1 && unlimitedFast && !firstWrite && currentReader?.hasBufferedBytes()) {
      budget.charge(16);
      const cp = budget.checkpointWork();
      if (!cp) {
        outBuf += formatBlock(block, used, address, options.formats[0]!);
        previous.set(block);
        hasPrevious = true;
        squeezed = false;
        address += used;
        used = 0;
        if (outBuf.length >= 16384) return flushOut();
        return;
      }
      return flushOut().then(() => cp).then(() => {
        const w = writeOut(formatBlock(block, used, address, options.formats[0]!));
        previous.set(block);
        hasPrevious = true;
        squeezed = false;
        address += used;
        used = 0;
        return w;
      });
    }
    return emitAsync();
  };
  for (const file of options.files.length ? options.files : [undefined]) {
    if (count === 0) break;
    const reader = new Reader(file, lifecycle);
    currentReader = reader;
    let opened = true;
    try {
      const skipped = await reader.open(skip, count);
      skip -= skipped;
      address += skipped;
    } catch (error) {
      budget.signal.throwIfAborted();
      if (!(error instanceof FsError)) throw error;
      opened = false;
      if (error.code !== "EISDIR") exitCode = 1;
      await lifecycle.write(`${name}: ${file ?? "stdin"}: ${fsDetail(error)}\n`, true);
    }
    if (opened) {
      while (count > 0) {
        if (skip === 0 && used === 0 && count >= blockSize && reader.hasBufferedBytes()) {
          const cp = budget.checkpointWork();
          if (cp) await cp;
          if (reader.canReadBlockSync(blockSize)) {
            reader.readBlockSync(block, blockSize);
            used = blockSize;
            count -= blockSize;
            const p = emit();
            if (p) await p;
            continue;
          }
        }
        if (skip === 0 && used === 0 && count >= blockSize && reader.canReadBlockSync(blockSize)) {
          reader.readBlockSync(block, blockSize);
          used = blockSize;
          count -= blockSize;
          const p = emit();
          if (p) await p;
          continue;
        }
        let byte: number;
        try { const b = reader.get(); byte = typeof b === "number" ? b : await b; }
        catch (error) {
          budget.signal.throwIfAborted();
          if (!(error instanceof FsError)) throw error;
          if (error.code !== "EISDIR") exitCode = 1;
          await lifecycle.write(`${name}: ${file ?? "stdin"}: ${fsDetail(error)}\n`, true);
          break;
        }
        if (byte < 0) break;
        if (skip > 0) { skip--; address++; continue; }
        block[used++] = byte;
        count--;
        if (used === blockSize) { const p = emit(); if (p) await p; }
      }
    }
    await flushOut();
    currentReader = undefined;
    await lifecycle.operation(() => reader.close());
  }
  if (used) { const p = emit(); if (p) await p; }
  await flushOut();
  const finalFormat = options.ordered.findLast(format => typeof format === "string" || format.finalUnit !== undefined);
  if (finalFormat && typeof finalFormat !== "string") await lifecycle.write(await formatCustom(finalFormat, block, 0, address, true, budget));
  else if (address > 0 && finalFormat) await lifecycle.write(address.toString(16).padStart(finalFormat === "C" ? 8 : 7, "0") + "\n");
  return exitCode;
}

async function execute(context: CommandContext, name: string, limits: HexdumpLimits, dialect: HexdumpCommandsOptions["dialect"]): Promise<{ exitCode: number }> {
  let lifecycle: Lifecycle | undefined;
  const caller = context.signal;
  caller.throwIfAborted();
  const stdout = context.stdout;
  caller.throwIfAborted();
  const capability = stdout.ownedOutput;
  caller.throwIfAborted();
  const consumer = capability?.consumerClosed;
  caller.throwIfAborted();
  consumer?.throwIfAborted();
  const failureHandler = stdout[outputFailure];
  caller.throwIfAborted();
  consumer?.throwIfAborted();
  const registerCleanup = context.registerCleanup;
  caller.throwIfAborted();
  consumer?.throwIfAborted();
  const destination = capability ?? stdout;
  const write = async (value: Uint8Array): Promise<void> => {
    lifecycle!.assertOpen();
    const method = destination.write;
    lifecycle!.assertOpen();
    await Reflect.apply(method, destination, [value]);
  };
  const captured: ByteSink = {
    write,
    ...(capability ? { ownedOutput: { consumerClosed: consumer!, write } } : {}),
    ...(failureHandler ? { [outputFailure]: failureHandler } : {}),
  };
  const admission = { closed: false };
  const output = createOutputOperation({ signal: caller, ...(registerCleanup ? { registerCleanup(cleanup) {
    caller.throwIfAborted();
    Reflect.apply(registerCleanup, context, [() => { admission.closed = true; return cleanup(); }]);
  } } : {}) }, captured);
  const budget = new Budget(context, limits, output.signal, caller, admission);
  let failure: { reason: unknown } | undefined;
  let primary: { reason: unknown } | undefined;
  let exitCode = 0;
  try {
    lifecycle = new Lifecycle(budget, output, captured, caller);
    exitCode = await dump(parse(budget, name, dialect), lifecycle, name);
  } catch (error) {
    primary = { reason: error };
    if (error instanceof HexdumpError && !output.signal.aborted && lifecycle) {
      exitCode = 1;
      try { await lifecycle.write(`${error.bare ? "" : name + ": "}${error.message}\n`, true); }
      catch (reporting) { failure = { reason: new AggregateError([error, reporting], "hexdump failure reporting failed") }; }
    } else failure = { reason: error };
  }
  try { await output.close(); }
  catch (cleanup) {
    const previous = failure ?? primary;
    failure = { reason: previous ? new AggregateError([previous.reason, cleanup], "hexdump execution and cleanup failed") : cleanup };
  }
  caller.throwIfAborted();
  output.signal.throwIfAborted();
  if (lifecycle?.diagnosticCancellation) throw lifecycle.diagnosticCancellation.reason;
  if (failure) throw failure.reason;
  return { exitCode };
}

export function createHexdumpCommand(options: HexdumpCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const dialect = options.dialect;
  return { name: "hexdump", description: "Display bytes as hexadecimal words or canonical hex and ASCII",
    execute: context => execute(context, "hexdump", limits, dialect),
  };
}

export function createHdCommand(options: HexdumpCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const dialect = options.dialect;
  return { name: "hd", description: "Display canonical hexadecimal and ASCII bytes",
    execute: context => execute(context, "hd", limits, dialect),
  };
}

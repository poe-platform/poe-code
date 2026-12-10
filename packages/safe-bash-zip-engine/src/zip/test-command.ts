import { createCommandArguments,toByteSource,FsError,type AdmittedHandles,type ByteSink } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { byteLength } from "safe-bash-io-engine/byte-encoding";
import { Budget,fail } from "safe-bash-io-engine/commands/archive/internal";
import { ZipFailure,zipPublicText } from "./options.js";
import type { ZipScope,ZipSpool } from "./safety.js";
import type { FuseRevision } from "@poe-code/safe-fs/runtime-core";

/** A literal argv grammar: spaces, quotes and backslash escapes, with no shell. */
export function parseZipTestCommand(value: string): readonly string[] {
  const words: string[] = [];
  let word = "";
  let quote = "";
  let active = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if ("\n\r\0;|&<>$`".includes(character)) throw new ZipFailure(16, "Invalid command arguments", "unsupported virtual test-command syntax");
    if (character === "\\" && quote !== "'") {
      const next = value[++index];
      if (next === undefined || "\n\r\0;|&<>$`".includes(next)) throw new ZipFailure(16, "Invalid command arguments", "invalid test-command escape");
      word += next;
      active = true;
    } else if (quote) {
      if (character === quote) quote = ""; else word += character;
    } else if (character === "'" || character === '"') { quote = character; active = true; }
    else if (character === " " || character === "\t") {
      if (active) { words.push(word); word = ""; active = false; }
    } else { word += character; active = true; }
  }
  if (quote) throw new ZipFailure(16, "Invalid command arguments", "unterminated test-command quote");
  if (active) words.push(word);
  if (!words[0] || words[0].includes("{}")) throw new ZipFailure(16, "Invalid command arguments", "invalid virtual test command");
  return words;
}

export async function testZipCommand(scope: ZipScope, command: readonly string[] | undefined, file: string | ZipSpool, budget: Budget, archive: string, quiet: boolean, password?: Uint8Array): Promise<void> {
  const { context, limits } = scope;
  const path = typeof file === "string" ? file : "/dev/fd/2147483647";
  let position = 0, accepting = true;
  let cursorWork: Promise<unknown> = Promise.resolve();
  const leases = new Set<() => Promise<void>>();
  const admittedHandles: AdmittedHandles | undefined = typeof file === "string" ? undefined : {
    async acquire(fd, rights, signal) {
      signal.throwIfAborted();
      if (!accepting || fd !== 2147483647 || rights.includes("write")) throw new FsError("EBADF");
      let closed = false;
      let closing: Promise<void> | undefined;
      const pending = new Set<Promise<unknown>>();
      const check = (signal: AbortSignal): void => { signal.throwIfAborted(); if (closed) throw new FsError("EBADF"); };
      const cursorOperation = async <Value>(signal: AbortSignal, action: () => Promise<Value> | Value): Promise<Value> => {
        check(signal);
        const operation = cursorWork.then(() => { check(signal); return action(); });
        cursorWork = operation.then(() => {}, () => {});
        pending.add(operation);
        try { return await operation; } finally { pending.delete(operation); }
      };
      const close = (): Promise<void> => {
        closed = true;
        return closing ??= Promise.allSettled([...pending]).then(() => { leases.delete(close); });
      };
      leases.add(close);
      return { identity: file.stat.ino, get position() { return position; },
        ...(rights.includes("stat") ? {
          stat(signal: AbortSignal, expected?: FuseRevision) { return cursorOperation(signal, () => file.getattr(signal, expected)); },
          async fileInfo(signal: AbortSignal) { check(signal); return { seekable: true }; },
          async seekEnd(signal: AbortSignal) { check(signal); return BigInt(file.source.size); },
        } : {}),
        ...(rights.includes("seek") ? { async seek(offset: number, signal: AbortSignal) {
          await cursorOperation(signal, () => { if (!Number.isSafeInteger(offset) || offset < 0) throw new FsError("EINVAL"); position = offset; });
        } } : {}),
        ...(rights.includes("read") ? { async read(count: number, signal: AbortSignal) {
          return cursorOperation(signal, async () => {
            if (!Number.isSafeInteger(count) || count < 0) throw new FsError("EINVAL");
            const value = await file.source.read(Math.min(position, file.source.size), Math.min(count, Math.max(0, file.source.size - position)));
            check(signal); position += value.length;
            return { done: !value.length, value };
          });
        } } : {}),
        close,
      };
    },
  };
  let outputBytes = 0;
  const sink: ByteSink = { async write(chunk) {
    context.signal.throwIfAborted();
    if (chunk.length > limits.maxTextBytes - outputBytes) fail("ZIP test-command output limit exceeded");
    outputBytes += chunk.length;
  } };
  try {
    if (!context.invoke) fail("virtual command invocation unavailable");
    const virtualCommand = command ?? ["unzip", "-tqq"];
    const placeholders = virtualCommand.slice(1).some(word => word.includes("{}"));
    let argumentBytes = command === undefined && password !== undefined ? password.length + 4 : 0;
    for (const word of virtualCommand.slice(1)) {
      let placeholders = 0;
      for (let index = 0; index + 1 < word.length; index++) if (word[index] === "{" && word[index + 1] === "}") { placeholders++; index++; }
      const size = byteLength(word) + placeholders * (byteLength(path) - 2) + 1;
      if (size > limits.maxArgumentBytes - argumentBytes) fail("ZIP test-command argument byte limit exceeded");
      argumentBytes += size;
    }
    if (!placeholders && byteLength(path) + 1 > limits.maxArgumentBytes - argumentBytes) fail("ZIP test-command argument byte limit exceeded");
    const args = virtualCommand.slice(1).map(word => word.split("{}").join(path));
    if (!placeholders) args.push(path);
    const values = createCommandArguments(command === undefined && password !== undefined ? ["-P", shellValueFromBytes(password), ...args] : args);
    const result = await scope.operation(() => context.invoke!(virtualCommand[0]!, values.args, {
      argumentValues: values,
      ...(admittedHandles ? { admittedHandles } : {}),
      signal: context.signal, stdin: toByteSource(""), stdinIsDefault: true, stdout: sink, stderr: sink,
    }));
    if (result.exitCode !== 0) fail("ZIP virtual test command failed");
  } catch {
    context.signal.throwIfAborted();
    if (!quiet) await budget.output(`test of ${zipPublicText(archive)} FAILED\n`);
    throw new ZipFailure(8, "Zip file invalid, could not spawn unzip, or wrong unzip", "virtual test command failed; original files unmodified");
  } finally { accepting = false; await Promise.all([...leases].map(close => close())); }
  if (!quiet) await budget.output(`test of ${zipPublicText(archive)} OK\n`);
}

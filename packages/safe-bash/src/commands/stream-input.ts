import { BytePath } from "@poe-code/safe-fs/contracts";
import { readFuseFileStream } from "../contracts/filesystem.js";
import { FsError, type ByteSource, type CommandContext } from "../contracts/index.js";
import { shellValueBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { yieldTurn } from "../contracts/yield.js";
import { concatenate, diagnostic, encoder, input, pathOf } from "./internal.js";
import { quoteBytes } from "safe-bash-byte-codec-engine/quote";

export function streamPath(context: Pick<CommandContext, "cwd">, name: ShellValue): string | BytePath {
  const path = pathOf(context, shellValueText(name));
  if (typeof name === "string") return path;
  const bytes = shellValueBytes(name);
  const prefix = bytes[0] === 47 ? new Uint8Array() : encoder.encode(context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`);
  return new BytePath(concatenate([prefix, bytes]));
}

export function streamInput(context: CommandContext, name: ShellValue = "-"): ByteSource {
  if (typeof name === "string" || shellValueText(name) === "-") return input(context, shellValueText(name));
  return (async function* () {
    const source = readFuseFileStream(context.fs, streamPath(context, name), { signal: context.signal });
    const iterator = source[Symbol.asyncIterator]();
    context.registerCleanup?.(async () => { await iterator.return?.(undefined); });
    let total = 0, sinceYield = 0;
    try {
      while (true) {
        if (sinceYield >= 4 * 1024 * 1024) { await yieldTurn(context.signal); sinceYield = 0; }
        const step = await iterator.next();
        if (step.done) break;
        total += step.value.length;
        sinceYield += step.value.length;
        context.inputBudget?.check(total);
        yield step.value;
      }
    } finally { await iterator.return?.(undefined); }
  })();
}

export function streamName(name: ShellValue): string {
  return typeof name === "string" ? name : new TextDecoder().decode(quoteBytes(shellValueBytes(name), "filename", true));
}

export async function streamDiagnostic(context: CommandContext, error: unknown, name?: ShellValue): Promise<void> {
  if (name !== undefined && typeof name !== "string" && error instanceof FsError) {
    error = new FsError(error.code, { path: streamName(name), ...(error.syscall === undefined ? {} : { syscall: error.syscall }) });
  }
  await diagnostic(context, error, name === undefined ? undefined : shellValueText(name));
}

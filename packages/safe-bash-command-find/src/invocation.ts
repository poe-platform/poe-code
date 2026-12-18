import type { FusePath } from "@poe-code/safe-fs";
import { FsError } from "safe-bash-contracts";
import type { CommandContext, CommandHandler } from "safe-bash-contracts";
import { basename, dirname, normalizePath } from "safe-bash-contracts";
import type { CommandArguments } from "safe-bash-contracts/command";
import { byteLength } from "safe-bash-io-engine/byte-encoding";
import { replaceArgument, UsageError } from "safe-bash-io-engine/internal";

/** Keep literal byte arguments paired with their canonical carrier in each child. */
export function createFindInvocation(context: CommandContext, execute: CommandHandler,
  commandArguments: CommandArguments, command: string[], terminator: string,
  flushes: (() => Promise<void>)[], onFailure: () => void, execdir = false): (entry: { readonly display: string | Uint8Array; readonly path: FusePath }) => Promise<boolean> {
  const location = (entry: { readonly display: string | Uint8Array; readonly path: FusePath }) => {
    if (!execdir) return { display: entry.display, cwd: context.cwd };
    if (typeof entry.path === "string") return { display: `./${basename(entry.path) || "."}`, cwd: normalizePath(dirname(entry.path)) };
    const bytes = entry.path.bytes();
    const slash = bytes.lastIndexOf(47);
    let cwd: string;
    try { cwd = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, slash || 1)); }
    catch { throw new FsError("ENOTSUP", { message: "-execdir requires a UTF-8 working directory" }); }
    const display = new Uint8Array(bytes.length - slash + 1);
    display.set([46, 47]); display.set(bytes.subarray(slash + 1), 2);
    return { display, cwd: normalizePath(cwd) };
  };
  if (terminator === ";") return async entry => {
    const { display, cwd } = location(entry);
    const invocation = commandArguments.withValues(commandArguments.values.map((argument, index) => replaceArgument(typeof argument === "string" ? argument : commandArguments.bytes(index)!, "{}", display)));
    const childArguments = invocation.slice(1);
    return (await execute({ ...context, cwd, command: invocation.args[0]!, args: childArguments.args, argumentValues: childArguments, env: { ...context.env } })).exitCode === 0;
  };
  if (command.at(-1) !== "{}" || command.slice(0, -1).some(argument => argument.includes("{}"))) throw new UsageError("batched -exec requires exactly one final '{}' argument");
  const pending: (string | Uint8Array)[] = [];
  let bytes = 0;
  let cwd = context.cwd;
  const flush = async () => {
    if (!pending.length) return;
    const childArguments = commandArguments.withValues([...commandArguments.values.slice(1, -1), ...pending]);
    // Retire the batch before invoking a command that may fail after side effects.
    pending.length = 0; bytes = 0;
    const result = await execute({ ...context, cwd, command: command[0]!, args: childArguments.args, argumentValues: childArguments, env: { ...context.env } });
    if (result.exitCode !== 0) onFailure();
  };
  flushes.push(flush);
  return async entry => {
    const { display, cwd: directory } = location(entry);
    const size = byteLength(display) + 1;
    if (directory !== cwd || pending.length >= 1000 || bytes + size > 65536) await flush();
    cwd = directory;
    pending.push(display); bytes += size; return true;
  };
}

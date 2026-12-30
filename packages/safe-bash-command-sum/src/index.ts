import { BytePath } from "@poe-code/safe-fs/contracts";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError, getCommandArguments, toByteSource, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { digest } from "safe-bash-checksum-engine";
import { ByteInputBudget, resolveInputLimit, type ByteInputOptions, type ByteInputLimits } from "safe-bash-byte-input-engine";
import { define, diagnostic, encoder, filesystemDiagnostic, options as parseOptions, output, pathOf } from "safe-bash-io-engine/internal";

export interface SumCommandsOptions extends ByteInputOptions { readonly replace?: boolean; }
export type SumLimits = ByteInputLimits;

export function createSumCommand(options: SumCommandsOptions = {}): CommandDefinition {
  const maximum = resolveInputLimit(options);
  return define("sum", async context => {
    const arguments_ = getCommandArguments(context);
    const indices: number[] = [];
    let algorithm: "bsd" | "sysv" = "bsd";
    const parsed = parseOptions(context.args, "rs", { sysv: "s", help: false, version: false },
      context.env.POSIXLY_CORRECT !== undefined, index => indices.push(index), undefined,
      key => {
        if (key === "r" || key === "s") algorithm = key === "r" ? "bsd" : "sysv";
        return key !== "help" && key !== "version";
      });
    if (parsed.flags.has("help") || parsed.flags.has("version")) {
      await output(context, parsed.flags.has("help")
        ? "Usage: sum [OPTION]... [FILE]...\nPrint legacy checksums and block counts. Read stdin when FILE is omitted or -.\n  -r          BSD checksum, 1024-byte blocks (default)\n  -s, --sysv  System V checksum, 512-byte blocks\n  --help      Display this help\n  --version   Display implementation information\n"
        : "sum (safe-bash)\n");
      return { exitCode: 0 };
    }
    const budget = new ByteInputBudget(maximum, context.inputBudget);
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    context.registerCleanup?.(() => fs.destroy());
    let stdinUsed = false;
    let failed = false;
    try {
      for (const [index, operand] of (parsed.operands.length ? parsed.operands : ["-"]).entries()) {
        await yieldTurn(context.signal);
        budget.assertOpen(context.signal);
        const argumentIndex = indices[index];
        const filename = argumentIndex === undefined ? encoder.encode("-") : arguments_.bytes(argumentIndex)!;
        let result;
        try {
          let source;
          if (operand === "-") {
            source = stdinUsed ? toByteSource("") : context.stdin;
            stdinUsed = true;
          } else {
            const prefix = filename[0] === 47 ? new Uint8Array() : encoder.encode(pathOf(context, ".") + "/");
            const path = new Uint8Array(prefix.length + filename.length);
            path.set(prefix);
            path.set(filename, prefix.length);
            source = readFuseFileStream(fs, new BytePath(path), { signal: context.signal, chunkSize: 64 * 1024 });
          }
          result = await digest(budget.read(source, context.signal), algorithm, context.signal);
        } catch (error) {
          budget.assertOpen(context.signal);
          await diagnostic(context, error instanceof FsError
            ? new PublicDiagnostic(filesystemDiagnostic(error, context.env, operand)) : error);
          failed = true;
          continue;
        }
        const blockSize = algorithm === "bsd" ? 1024n : 512n;
        const blocks = String((result.length + blockSize - 1n) / blockSize);
        await output(context, `${result.hex} ${algorithm === "bsd" ? blocks.padStart(5) : blocks}`);
        if (parsed.operands.length) {
          await output(context, " ");
          await output(context, filename);
        }
        await output(context, "\n");
      }
      return { exitCode: failed ? 1 : 0 };
    } finally { await fs.destroy(); }
  }, 1, 1);
}

export function createSumCommands(options: SumCommandsOptions = {}): readonly CommandDefinition[] { return [createSumCommand(options)]; }
export function sumCommands(options: SumCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSumCommands(options);
  return { name: "sum-commands", setup(host) {
    if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}

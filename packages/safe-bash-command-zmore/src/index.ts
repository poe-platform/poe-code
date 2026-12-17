import { FsError, commandRuntimeIdentity, createCommandArguments, getCommandArguments, withInputByteBudget, writeText, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { define } from "safe-bash-io-engine/internal";
import { decodedInput, type GzipHelperOptions } from "safe-bash-compression-engine/decoded-input";
import { createPagerCommand } from "safe-bash-pager-engine";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export interface ZmoreLimits { readonly maxDecodedBytes: number; }
export type ZmoreCommandsOptions = GzipHelperOptions;

export function createZmoreCommand(options: ZmoreCommandsOptions = {}): CommandDefinition {
  const command = define("zmore", async context => {
    const args = getCommandArguments(context).args;
    const first = args[0];
    if (first?.startsWith("--h") || first?.startsWith("--v")) {
      await writeText(context.stdout, first.startsWith("--h")
        ? "Usage: zmore [OPTION]... [FILE]...\nLike 'more', but operate on the uncompressed contents of any compressed FILEs.\n"
        : "zmore (safe-bash virtual implementation)\n");
      return { exitCode: 0 };
    }
    if (first !== "--" && first?.startsWith("-") && first.length > 1) {
      await writeText(context.stderr, `zmore: ${first}: unknown option; try 'zmore --help' for help\n`);
      return { exitCode: 1 };
    }
    const operands = createCommandArguments(["--", ...args.slice(first === "--" ? 1 : 0)]);
    const decode = decodedInput(context, options, undefined, [".gz", ".z", ".Z"]);
    return createPagerCommand("more", {}, async function* (file) {
      try { yield* decode(file); }
      catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof PublicDiagnostic) && !(error instanceof FsError)) throw error;
        // Resource limits remain failures; gzip's file/codec diagnostics are pager input.
        if (error instanceof FsError && error.code === "EFBIG") throw error;
        const message = error instanceof FsError && error.code === "ENOENT" ? "No such file or directory"
          : error.message === "incorrect data check (CRC)" ? "invalid compressed data--crc error"
          : error.message;
        yield new TextEncoder().encode(`${error instanceof PublicDiagnostic ? "\n" : ""}gzip: ${file === "-" ? "stdin" : file}: ${message}\n`);
      }
    }).execute({ ...context, args: operands.args, argumentValues: operands });
  }, 2);
  return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
}

export function createZmoreCommands(options: ZmoreCommandsOptions = {}): readonly CommandDefinition[] {
  return [createZmoreCommand(options)];
}

export function zmoreCommands(options: ZmoreCommandsOptions = {}): VirtualShellPlugin {
  const commands = createZmoreCommands(options);
  return { name: "zmore-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}

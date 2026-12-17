import { commandRuntimeIdentity, getCommandArguments, withInputByteBudget, writeText, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { define } from "safe-bash-io-engine/internal";
import { decodedInput, type GzipHelperOptions } from "safe-bash-compression-engine/decoded-input";
import { createPagerCommand } from "safe-bash-pager-engine";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export interface ZlessLimits { readonly maxDecodedBytes: number; }
export type ZlessCommandsOptions = GzipHelperOptions;

export function createZlessCommand(options: ZlessCommandsOptions = {}): CommandDefinition {
  const command = define("zless", async context => {
    const first = getCommandArguments(context).args[0];
    if (first === "--help" || first === "--version") {
      await writeText(context.stdout, first === "--help"
        ? "Usage: zless [OPTION]... [FILE]...\nLike 'less', but operate on the uncompressed contents of any compressed FILEs.\n\nOptions are the same as for 'less'.\n"
        : "zless (safe-bash virtual implementation)\n");
      return { exitCode: 0 };
    }
    const decode = decodedInput(context, options);
    return createPagerCommand("less", {}, async function* (file) {
      try { yield* decode(file); }
      catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof PublicDiagnostic)) throw error;
        // Like LESSOPEN's gzip pipe, codec failure ends this operand, not less.
        await writeText(context.stderr, `gzip: ${file}: ${error.message}\n`);
      }
    }).execute(context);
  }, 2);
  return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
}

export function createZlessCommands(options: ZlessCommandsOptions = {}): readonly CommandDefinition[] {
  return [createZlessCommand(options)];
}

export function zlessCommands(options: ZlessCommandsOptions = {}): VirtualShellPlugin {
  const commands = createZlessCommands(options);
  return { name: "zless-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}

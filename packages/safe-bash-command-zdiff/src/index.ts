import { commandRuntimeIdentity, getCommandArguments, withInputByteBudget, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { define, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { type GzipHelperOptions } from "safe-bash-compression-engine/decoded-input";
import { createDiffCommand } from "safe-bash-command-diff";
import { decodedContext } from "safe-bash-compression-engine/decoded-input";
import { normalizePath } from "safe-bash-contracts/path";
import { flags } from "safe-bash-command-diff/diff-options";

export interface ZdiffLimits { readonly maxDecodedBytes: number; }
export type ZdiffCommandsOptions = GzipHelperOptions;

export function createZdiffCommand(options: ZdiffCommandsOptions = {}): CommandDefinition {
  const utility = createDiffCommand();
  const command = define("zdiff", async context => {
    if (context.args.includes("--help") || context.args.includes("--version")) return utility.execute(context);
    const files = flags(context.args, true).files;
    if (files.length === 1) {
      const file = files[0]!;
      const suffix = [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz"].find(suffix => file.endsWith(suffix));
      if (!suffix) throw new UsageError(`${file}: unknown compressed file extension`);
      const carrier = getCommandArguments(context);
      const args = carrier.concat(carrier.withValues([file.slice(0, -suffix.length)]));
      context = { ...context, args: args.args, argumentValues: args };
    }
    const compressed = new Set(files.filter(file => file === "-" || file.includes(".gz") || file.includes("-gz")
      || [".z", "-z", ".Z", "-Z", ".tgz", ".taz"].some(suffix => file.endsWith(suffix)))
      .map(file => file === "-" ? file : normalizePath(pathOf(context, file))));
    const decoded = decodedContext(context, options, name => compressed.has(name)
      ? files.length === 1 ? "strict" : "auto" : "raw");
    try { return await utility.execute(decoded); }
    finally { await decoded.fs.destroy(); }
  }, 2);
  return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
}

export function createZdiffCommands(options: ZdiffCommandsOptions = {}): readonly CommandDefinition[] {
  return [createZdiffCommand(options)];
}

export function zdiffCommands(options: ZdiffCommandsOptions = {}): VirtualShellPlugin {
  const commands = createZdiffCommands(options);
  return { name: "zdiff-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}

import { commandRuntimeIdentity, getCommandArguments, withInputByteBudget, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { define, output, pathOf, UsageError } from "safe-bash-io-engine/internal";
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
    // GNU zdiff handles information before diff, except after -- or a short option needing a value.
    for (let index = 0; index < context.args.length; index++) {
      const arg = context.args[index]!;
      if (arg === "--") break;
      if (["-C", "-D", "-F", "-I", "-S", "-U", "-W", "-X", "-x"].includes(arg)) { index++; continue; }
      if (arg.startsWith("--h") || arg.startsWith("--v")) {
        await output(context, arg.startsWith("--h")
          ? "Usage: zdiff [OPTION]... FILE1 [FILE2]\nCompare gzip or plain files using diff options.\nWith one compressed FILE1, compare it with the raw file obtained by removing its suffix.\n\n  --help     display this help and exit\n  --version  display implementation information and exit\n"
          : "zdiff (safe-bash)\n");
        return { exitCode: 0 };
      }
    }
    const { files, noDereference } = flags(context.args, true);
    if (files.length === 1) {
      const file = files[0]!;
      const suffix = [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz"].find(suffix => file.endsWith(suffix));
      if (!suffix) throw new UsageError(`${file}: unknown compressed file extension`);
      const carrier = getCommandArguments(context);
      const args = carrier.concat(carrier.withValues([file.slice(0, -suffix.length)]));
      context = { ...context, args: args.args, argumentValues: args };
    }
    const operands = files.filter(file => file !== "-").map(file => normalizePath(pathOf(context, file)));
    const compressed = new Set(files.filter(file => file === "-" || file.includes(".gz") || file.includes("-gz")
      || [".z", "-z", ".Z", "-Z", ".tgz", ".taz"].some(suffix => file.endsWith(suffix)))
      .map(file => file === "-" ? file : normalizePath(pathOf(context, file))));
    // Parent directory links must still resolve under --no-dereference.
    const decoded = decodedContext(context, options, name => compressed.has(name)
      ? files.length === 1 ? "strict" : "auto" : "raw", name => !noDereference || operands.some(file => file.startsWith(name + "/")));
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

import { commandRuntimeIdentity, getCommandArguments, withInputByteBudget, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { define, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { type GzipHelperOptions } from "safe-bash-compression-engine/decoded-input";
import { createCmpCommand } from "safe-bash-command-cmp";
import { decodedContext } from "safe-bash-compression-engine/decoded-input";
import { options as parseOptions } from "safe-bash-io-engine/internal";

export interface ZcmpLimits { readonly maxDecodedBytes: number; }
export type ZcmpCommandsOptions = GzipHelperOptions;

export function createZcmpCommand(options: ZcmpCommandsOptions = {}): CommandDefinition {
  const utility = createCmpCommand();
  const command = define("zcmp", async context => {
    if (context.args.includes("--help") || context.args.includes("--version")) return utility.execute(context);
    const files = parseOptions(context.args, "bcli:n:sv", { "print-bytes": "b", "print-chars": "c", "ignore-initial": "i", verbose: "l", bytes: "n", silent: "s", quiet: "s", version: "v", help: false }).operands;
    if (files.length > 2) throw new UsageError(`extra operand '${files[2]}'`);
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
      .map(file => file === "-" ? file : pathOf(context, file)));
    const decoded = decodedContext(context, options, name => compressed.has(name)
      ? files.length === 1 ? "strict" : "auto" : "raw");
    try {
      const result = await utility.execute(decoded);
      if (result.exitCode === 0 && files.length === 2 && files.every(file => file === "-")) {
        // cmp skips shared stdin; gzip must still validate it and enforce its budget.
        for await (const ignoredChunk of decoded.stdin) { /* discard validated bytes */ }
      }
      return result;
    }
    finally { await decoded.fs.destroy(); }
  }, 2);
  return { ...command, runtimeIdentity: commandRuntimeIdentity, execute: withInputByteBudget(async context => command.execute(context)) };
}

export function createZcmpCommands(options: ZcmpCommandsOptions = {}): readonly CommandDefinition[] {
  return [createZcmpCommand(options)];
}

export function zcmpCommands(options: ZcmpCommandsOptions = {}): VirtualShellPlugin {
  const commands = createZcmpCommands(options);
  return { name: "zcmp-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}

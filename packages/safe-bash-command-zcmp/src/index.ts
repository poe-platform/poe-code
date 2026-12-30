import { commandRuntimeIdentity, getCommandArguments, withInputByteBudget, type CommandDefinition, type FuseInode, type VirtualShellPlugin } from "safe-bash-contracts";
import { openCommandFile } from "safe-bash-contracts/filesystem-descriptor";
import { define, output, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { type GzipHelperOptions } from "safe-bash-compression-engine/decoded-input";
import { createCmpCommand } from "safe-bash-command-cmp";
import { decodedContext } from "safe-bash-compression-engine/decoded-input";
import { options as parseOptions } from "safe-bash-io-engine/internal";

export interface ZcmpLimits { readonly maxDecodedBytes: number; }
export type ZcmpCommandsOptions = GzipHelperOptions;

export function createZcmpCommand(options: ZcmpCommandsOptions = {}): CommandDefinition {
  const command = define("zcmp", async context => {
    const parsed = parseOptions(context.args, "bcli:n:sv", { "print-bytes": "b", "print-chars": "c", "ignore-initial": "i", verbose: "l", bytes: "n", silent: "s", quiet: "s", version: "v", help: false });
    if (parsed.flags.has("help") || parsed.flags.has("v")) {
      await output(context, parsed.flags.has("help") ? `Usage: zcmp [OPTION]... FILE1 [FILE2]
Compare files byte by byte, decoding compressed inputs.
If FILE2 is omitted, compare the decoded FILE1 with the filename obtained
by removing its compressed suffix (for example, file.gz with file).

Options are the same as for cmp; use cmp --help for comparison options.
Exit status is 0 if inputs are the same, 1 if different, 2 if trouble.
` : "zcmp (virtual-bash, GNU gzip 1.12 profile)\n");
      return { exitCode: 0 };
    }
    const files = parsed.operands;
    if (files.length > 2) throw new UsageError(`extra operand '${files[2]}'`);
    // Open explicit operands before suffix validation or cmp's silent handling.
    // Leave the implicit counterpart to cmp and do not read or decode payloads.
    for (const name of files) {
      if (name === "-") continue;
      const file = await openCommandFile({ ...context, descriptorCleanup: "caller" }, pathOf(context, name), { flag: "r", access: "read" });
      await file.release();
    }
    const labels: [string, string] = [files[0] ?? "-", files[1] ?? "-"];
    if (files.length === 1) {
      const file = files[0]!;
      const suffix = [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz"].find(suffix => file.endsWith(suffix));
      if (!suffix) throw new UsageError(`${file}: unknown compressed file extension`);
      const carrier = getCommandArguments(context);
      const args = carrier.concat(carrier.withValues([file.slice(0, -suffix.length)]));
      context = { ...context, args: args.args, argumentValues: args };
      labels[1] = file.slice(0, -suffix.length);
    }
    const compressed = new Set(files.filter(file => file === "-" || file.includes(".gz") || file.includes("-gz")
      || [".z", "-z", ".Z", "-Z", ".tgz", ".taz"].some(suffix => file.endsWith(suffix)))
      .map(file => file === "-" ? file : pathOf(context, file)));
    const decodedFiles = files.slice(0, 2).map(file => compressed.has(file === "-" ? file : pathOf(context, file)));
    if (decodedFiles[0]) labels[0] = decodedFiles[1] && !files.every(file => file === "-") ? "/dev/fd/5" : "-";
    if (decodedFiles[1]) labels[1] = "-";
    const utility = createCmpCommand({ inputLabels: labels });
    const decoded = decodedContext(context, options, name => compressed.has(name)
      ? files.length === 1 ? "strict" : "auto" : "raw");
    // GNU zcmp feeds decoded operands through pipes. Their scratch-file sizes
    // must not narrow cmp's verbose offset column; raw files retain their sizes.
    const paths = new Map<FuseInode, string>([[decoded.fs.root, ""]]);
    const lookup = decoded.fs.lookup.bind(decoded.fs);
    const getattr = decoded.fs.getattr.bind(decoded.fs);
    decoded.fs.lookup = async (parent, name, settings) => {
      const entry = await lookup(parent, name, settings);
      const path = `${paths.get(parent)}/${new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(name)}`;
      paths.set(entry.ino, path);
      return compressed.has(path) && entry.attr.type === "file"
        ? { ...entry, attr: { ...entry.attr, type: "fifo" } } : entry;
    };
    decoded.fs.getattr = async (ino, fh, settings) => {
      const attr = await getattr(ino, fh, settings);
      return compressed.has(paths.get(ino)!) && attr.type === "file" ? { ...attr, type: "fifo" } : attr;
    };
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

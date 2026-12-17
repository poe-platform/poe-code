import { readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import type { CommandDefinition } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts";
import { define, diagnostic, options, output, pathOf, requireOperands } from "safe-bash-io-engine/internal";
import { admitFilesystemModes } from "safe-bash-io-engine/commands/filesystem-requirements";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { canonicalizeReadlinkMissing } from "safe-bash-io-engine/commands/readlink-missing";
import { canonicalizeExistingParent } from "safe-bash-io-engine/commands/canonicalize-existing-parent";
import type { VirtualShellPlugin } from "safe-bash-contracts";
export interface ReadlinkLimits { readonly maxArgumentBytes: number; }
export interface ReadlinkCommandsOptions { readonly replace?: boolean; readonly limits?: Partial<ReadlinkLimits>; }
export function createReadlinkCommand(configuration: ReadlinkCommandsOptions = {}): CommandDefinition {
 const max = configuration.limits?.maxArgumentBytes ?? Infinity; if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1)) throw new RangeError("maxArgumentBytes must be positive");
 const definition = define("readlink", async context => {
  if (max !== Infinity) { let bytes = 0; for (const value of getCommandArguments(context).values) { bytes += shellValueByteLength(value); if (bytes > max) throw new FsError("EFBIG", { message: "argument byte limit exceeded" }); } }
      const longOptions: Record<string, string | false> = {
        canonicalize: "f", "canonicalize-existing": "e", "canonicalize-missing": "m",
        zero: "z", "no-newline": "n", verbose: "v", quiet: "q", silent: "s", help: false, version: false,
      };
      const args = [...context.args];
      for (let index = 0; index < args.length; index++) {
        const argument = args[index]!;
        if (argument === "--" || context.env.POSIXLY_CORRECT !== undefined && (argument === "-" || !argument.startsWith("-"))) break;
        if (!argument.startsWith("--")) continue;
        const equals = argument.indexOf("=");
        const name = argument.slice(2, equals < 0 ? undefined : equals);
        const matches = Object.keys(longOptions).filter(option => option.startsWith(name));
        const resolved = Object.hasOwn(longOptions, name) ? name : matches.length === 1 ? matches[0] : undefined;
        if (resolved === undefined) continue;
        args[index] = `--${resolved}${equals < 0 ? "" : argument.slice(equals)}`;
        if (resolved === "help" || resolved === "version") {
          args.length = index + 1;
          break;
        }
      }
      let verboseMode = "default" as "default" | "verbose" | "quiet";
      const arguments_ = getCommandArguments(context);
      const operandIndices: number[] = [];
      let mode = "link";
      const parsed = options(args, "femnzvqs", longOptions, context.env.POSIXLY_CORRECT !== undefined, index => operandIndices.push(index), undefined, key => {
        if (key === "v") verboseMode = "verbose";
        else if (key === "q" || key === "s") verboseMode = "quiet";
        else if (key === "f" || key === "e" || key === "m") mode = key;
      });
      const information = parsed.flags.has("help") ? "--help" : parsed.flags.has("version") ? "--version" : undefined;
      if (information !== undefined) {
        await output(context, gnuInformationSync("readlink", [information])!);
        return { exitCode: 0 };
      }
      requireOperands(parsed.operands);
      if (parsed.flags.has("n") && parsed.operands.length > 1) {
        await diagnostic(context, new PublicDiagnostic("ignoring --no-newline with multiple arguments"));
      }
      const operandContext = context.env.POSIXLY_CORRECT !== undefined || verboseMode === "verbose"
        ? context
        : { ...context, stderr: { async write() {} } };
      let operandIndex = 0;
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      let exitCode = 0;
      for (let operand of parsed.operands) {
        context.signal.throwIfAborted();
        let result: string;
        try {
          const value = arguments_.values[operandIndices[operandIndex++]!]!;
          if (typeof value !== "string") {
            // A string-only filesystem cannot address malformed UTF-8 without changing its identity.
            try { operand = decoder.decode(shellValueBytes(value)); }
            catch { throw new FsError("ENOENT", { path: operand, syscall: "readlink" }); }
          }
          const path = pathOf(context, operand);
          admitFilesystemModes(context, "readlink", [mode === "link" ? "link" : "canonical"]);
          if (mode === "m") result = await canonicalizeReadlinkMissing(context, path);
          else if (mode === "e" || mode === "f") result = await canonicalizeExistingParent(context, path, mode === "e");
          else result = await readlinkFusePath(context.fs, path, { signal: context.signal });
        } catch (error) {
          context.signal.throwIfAborted();
          await diagnostic(operandContext, error instanceof FsError && error.path === undefined
            ? new FsError(error.code, { path: operand, syscall: "readlink", cause: error })
            : error);
          exitCode = 1;
          continue;
        }
        await output(context, result + (parsed.flags.has("n") && parsed.operands.length === 1 ? "" : parsed.flags.has("z") ? "\0" : "\n"));
      }
      return { exitCode };
    }, 1, 1);
 return definition;
}
export function createReadlinkCommands(options: ReadlinkCommandsOptions = {}): readonly CommandDefinition[] { return [createReadlinkCommand(options)]; }
export function readlinkCommands(options: ReadlinkCommandsOptions = {}): VirtualShellPlugin { const commands = createReadlinkCommands(options); return { name: "readlink-commands", setup(host) { if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`); for (const command of commands) host.commands.register(command, {replace: options.replace ?? false}); } }; }

import { getCommandArguments } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes } from "safe-bash-contracts/value";

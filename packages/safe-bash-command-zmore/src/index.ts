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
    const input = async function* (file: string) {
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
    };
    const pager = (context.env.PAGER || "more").split(/[ \t\n]+/u).filter(Boolean);
    if (pager.length === 1 && pager[0] === "more") {
      if (operands.args.length <= 2) {
        // The wrapper gives more stdin for a single file, without a filename heading.
        const pagerArgs = createCommandArguments([]);
        return createPagerCommand("more", {}, () => input(operands.args[1] ?? "-")).execute({
          ...context, args: pagerArgs.args, argumentValues: pagerArgs,
        });
      }
      return createPagerCommand("more", {}, input).execute({ ...context, args: operands.args, argumentValues: operands });
    }
    if (!context.invoke) {
      await writeText(context.stderr, "zmore: PAGER requires command invocation support\n");
      return { exitCode: 126 };
    }
    const pagerArgs = createCommandArguments(pager.slice(1));
    const files = operands.args.slice(1);
    let exitCode = 0;
    for (const file of files.length ? files : ["-"]) {
      context.signal.throwIfAborted();
      if (files.length > 1) await writeText(context.stdout, `::::::::::::::\n${file}\n::::::::::::::\n`);
      const result = await context.invoke(pager[0] ?? "more", pagerArgs.args, {
        argumentValues: pagerArgs, externalInvocation: true, stdin: input(file),
        stdout: context.stdout, stderr: context.stderr, signal: context.signal,
        cwd: context.cwd, env: context.env,
      });
      exitCode = result.exitCode;
    }
    return { exitCode };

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

import { createOutputOperation } from "safe-bash-contracts/output";
import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { collectInputs, isDirectory } from "./inputs.js";
import { ProgramError } from "safe-bash-regex-engine/text/budget";
import { optimizeSvg } from "@poe-code/graphviz-ast";
import {
  basename,
  dirname,
  joinPath,
  mkdirFusePath,
  pathOf,
  commandRuntimeIdentity,
  getCommandArguments,
  writeText,
  type CommandDefinition,
  type VirtualShellPlugin
} from "safe-bash-contracts";
import {
  settings,
  inputReader,
  output,
  diagnostic,
  plugin,
  UsageError,
  type GraphvizLimits,
  type GraphvizCommandsOptions
} from "safe-bash-graphviz-engine";
export interface SvgoLimits extends GraphvizLimits {
  readonly maxEntries: number;
}
export interface SvgoCommandsOptions extends GraphvizCommandsOptions {
  readonly limits?: Partial<SvgoLimits>;
}
export function createSvgoCommand(options: SvgoCommandsOptions = {}): CommandDefinition {
  const limits = { ...settings(options), maxEntries: options.limits?.maxEntries ?? 10000 };
  return {
    name: "svgo",
    description: "Optimize SVG documents",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      const operation = createOutputOperation(context, { write: async () => {} });
      inheritYieldCheckpoint(context.signal, operation.signal);
      context = {
        ...context,
        signal: operation.signal,
        stdout: operation.child(context.stdout).output
      };
      try {
        context.signal.throwIfAborted();
        const args = getCommandArguments(context).args;
        const inputs: string[] = [],
          operands: string[] = [],
          outputs: string[] = [],
          exclusions: string[] = [];
        let literal: string | undefined,
          folder: string | undefined,
          recursive = false,
          precision = 3,
          indent = 2,
          pretty = false,
          multipass = false,
          end = false;
        for (let i = 0; i < args.length; i++) {
          let arg = args[i]!;
          let attached: string | undefined;
          if (!end && arg.startsWith("--") && arg.includes("=")) {
            const equals = arg.indexOf("=");
            attached = arg.slice(equals + 1);
            arg = arg.slice(0, equals);
          }
          if (!end && arg === "--") {
            end = true;
            continue;
          }
          if (!end && (arg === "--help" || arg === "-h")) {
            await writeText(
              context.stdout,
              "Usage: svgo [INPUT...] [-i INPUT...] [-s STRING] [-o OUTPUT...]\n            [-f FOLDER] [-r|--recursive] [--exclude PATTERN...]\n            [--multipass] [-p PRECISION] [--pretty] [--indent N] [-q|--quiet]\nFile input is optimized in place unless -o is supplied. Stdin and strings default to stdout.\n"
            );
            return { exitCode: 0 };
          }
          if (
            !end &&
            (arg === "--multipass" ||
              arg === "--pretty" ||
              arg === "-q" ||
              arg === "--quiet" ||
              arg === "-r" ||
              arg === "--recursive")
          ) {
            if (arg === "-r" || arg === "--recursive") recursive = true;
            if (arg === "--multipass") multipass = true;
            if (arg === "--pretty") pretty = true;
            continue;
          }
          if (!end && arg !== "-" && arg.startsWith("-")) {
            if (
              ![
                "-i",
                "--input",
                "-f",
                "--folder",
                "--exclude",
                "-s",
                "--string",
                "-o",
                "--output",
                "-p",
                "--precision",
                "--indent"
              ].includes(arg)
            )
              throw new UsageError(`unknown option: ${arg}`);
            const value = attached ?? args[++i];
            if (value === undefined) throw new UsageError(`missing value for ${arg}`);
            if (["-i", "--input", "-o", "--output", "--exclude"].includes(arg)) {
              const values =
                arg === "--exclude"
                  ? exclusions
                  : arg === "-i" || arg === "--input"
                    ? inputs
                    : outputs;
              values.push(value);
              while (
                attached === undefined &&
                i + 1 < args.length &&
                (args[i + 1] === "-" || !args[i + 1]!.startsWith("-"))
              )
                values.push(args[++i]!);
            } else if (arg === "-f" || arg === "--folder") folder = value;
            else if (arg === "-s" || arg === "--string") {
              if (literal !== undefined) throw new UsageError("multiple strings");
              literal = value;
            } else {
              const n = Number(value);
              if (
                !value.trim() ||
                !Number.isInteger(n) ||
                n < 0 ||
                n > (arg === "--indent" ? 16 : 15)
              )
                throw new UsageError(`invalid ${arg}`);
              if (arg === "--indent") indent = n;
              else precision = n;
            }
          } else {
            operands.push(arg);
          }
        }
        const selectedInputs = inputs.length ? inputs : operands;
        if (selectedInputs.length && literal !== undefined)
          throw new UsageError("choose input or string");
        const jobs = await collectInputs(
          context,
          selectedInputs,
          outputs,
          folder,
          recursive,
          exclusions,
          limits
        );
        if (literal !== undefined || (!selectedInputs.length && folder === undefined))
          jobs.push({ input: "-", output: outputs[0] ?? "-" });
        const read = inputReader(context, limits);
        let outputBytes = 0;
        for (const job of jobs) {
          const source = await read(job.input, job.input === "-" ? literal : undefined);
          await yieldTurn(context.signal);
          let result = source;
          for (let pass = 0; pass < (multipass ? 10 : 1); pass++) {
            await yieldTurn(context.signal);
            const next = optimizeSvg(result, { precision });
            if (next === result) break;
            result = next;
          }
          if (pretty) result = optimizeSvg(result, { precision, pretty, indent });
          const bytes = new TextEncoder().encode(result);
          outputBytes += bytes.length;
          if (outputBytes > limits.maxOutputBytes)
            throw new UsageError("output byte limit exceeded");
          let target = job.output;
          if (target !== "-") {
            if (job.input !== "-" && (await isDirectory(context, target)))
              target = joinPath(target, basename(job.input));
            await mkdirFusePath(context.fs, dirname(pathOf(context, target)), {
              signal: context.signal,
              recursive: true
            });
          }
          await output(context, bytes, target, limits);
        }
        return { exitCode: 0 };
      } catch (error) {
        return diagnostic(
          context,
          error instanceof ProgramError ? new UsageError(error.message) : error
        );
      } finally {
        await operation.close();
      }
    }
  };
}
export function createSvgoCommands(
  options: SvgoCommandsOptions = {}
): readonly CommandDefinition[] {
  return [createSvgoCommand(options)];
}
export function svgoCommands(options: SvgoCommandsOptions = {}): VirtualShellPlugin {
  return plugin("svgo-commands", createSvgoCommands(options), options.replace);
}

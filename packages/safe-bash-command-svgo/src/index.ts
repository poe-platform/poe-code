import { createOutputOperation } from "safe-bash-contracts/output";
import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { collectInputs, inputReader, isDirectory } from "./inputs.js";
import { ProgramError } from "safe-bash-regex-engine/text/budget";
import { optimize } from "./optimize.js";
import { version } from "#svgo-runtime";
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
  output,
  diagnostic,
  plugin,
  UsageError,
  type GraphvizLimits,
  type GraphvizCommandsOptions
} from "safe-bash-graphviz-engine/common";
export interface SvgoLimits extends GraphvizLimits {
  readonly maxEntries: number;
}
export interface SvgoCommandsOptions extends GraphvizCommandsOptions {
  /** Omitted quotas and Infinity impose no policy cap. */
  readonly limits?: Partial<SvgoLimits>;
}
export function createSvgoCommand(options: SvgoCommandsOptions = {}): CommandDefinition {
  const limits = { ...settings({ limits: {
    maxInputBytes: Infinity,
    maxOutputBytes: Infinity,
    maxNodes: Infinity,
    maxEdges: Infinity,
    maxPixels: Infinity,
    maxLayoutCost: Infinity,
    ...options.limits
  } }), maxEntries: options.limits?.maxEntries ?? Infinity };
  return {
    name: "svgo",
    description: "Optimize SVG documents",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      const operation = createOutputOperation(context, { write: async () => {} });
      inheritYieldCheckpoint(context.signal, operation.signal);
      const owner = context;
      let budgetFailure: { reason: unknown } | undefined;
      const releases: (() => void)[] = [];
      const retained: (() => void)[] = [];
      const reserve = (bytes: number, persistent = false) => {
        if (!bytes) return;
        try {
          const release = owner.memoryBudget?.reserve(bytes);
          if (release) (persistent ? retained : releases).push(release);
        } catch (reason) {
          budgetFailure = { reason };
          throw reason;
        }
      };
      context = {
        ...context,
        ...(owner.memoryBudget && { memoryBudget: { reserve(bytes: number) {
          try { return owner.memoryBudget!.reserve(bytes); }
          catch (reason) { budgetFailure = { reason }; throw reason; }
        } } }),
        signal: operation.signal,
        checkBudget() {
          if (budgetFailure) throw budgetFailure.reason;
          try {
            owner.checkBudget?.();
          } catch (reason) {
            budgetFailure = { reason };
            throw reason;
          }
        },
        stdout: operation.child(context.stdout).output
      };
      try {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        const args = getCommandArguments(context).args;
        const inputs: string[] = [],
          operands: string[] = [],
          outputs: string[] = [],
          exclusions: string[] = [];
        let literal: string | undefined,
          folder: string | undefined,
          recursive = false,
          config: string | undefined,
          precision: number | undefined,
          indent: number | undefined,
          pretty: boolean | undefined,
          multipass: boolean | undefined,
          datauri: string | undefined,
          eol: string | undefined,
          finalNewline: boolean | undefined,
          quiet: boolean | undefined,
          showPlugins = false,
          end = false;
        for (let i = 0; i < args.length; i++) {
          context.checkBudget?.();
          let arg = args[i]!;
          if (!end && arg === "--") {
            end = true;
            continue;
          }
          if (!end && (arg === "--version" || arg === "-v")) {
            await output(context, new TextEncoder().encode(version + "\n"), "-", limits);
            return { exitCode: 0 };
          }
          if (!end && (arg === "--help" || arg === "-h")) {
            await writeText(
              context.stdout,
              "Usage: svgo [INPUT...] [-i INPUT...] [-s STRING] [-o OUTPUT...]\n            [-f FOLDER] [-r|--recursive] [--exclude PATTERN...]\n            [--config FILE] [--show-plugins] [-v|--version]\n            [--multipass] [-p PRECISION] [--pretty] [--indent N] [-q|--quiet]\n            [--datauri base64|enc|unenc] [--eol lf|crlf]\n            [--final-newline] [--no-color]\nFile input is optimized in place unless -o is supplied.\nStdin and strings default to stdout.\n"
            );
            return { exitCode: 0 };
          }
          if (!end && arg === "--show-plugins") {
            showPlugins = true;
            continue;
          }
          if (
            !end &&
            (arg === "--multipass" ||
              arg === "--pretty" ||
              arg === "--final-newline" ||
              arg === "--no-color" ||
              arg === "-q" ||
              arg === "--quiet" ||
              arg === "-r" ||
              arg === "--recursive")
          ) {
            if (arg === "-r" || arg === "--recursive") recursive = true;
            if (arg === "--multipass") multipass = true;
            if (arg === "--pretty") pretty = true;
            if (arg === "--final-newline") finalNewline = true;
            if (arg === "-q" || arg === "--quiet") quiet = true;
            continue;
          }
          if (!end && arg !== "-" && arg.startsWith("-")) {
            let attached: string | undefined;
            if (arg.startsWith("--") && arg.includes("=")) {
              const equals = arg.indexOf("=");
              attached = arg.slice(equals + 1);
              arg = arg.slice(0, equals);
            } else if (arg.length > 2 && ["-i", "-f", "-s", "-o", "-p"].includes(arg.slice(0, 2))) {
              attached = arg.slice(2);
              arg = arg.slice(0, 2);
            }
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
                "--indent",
                "--config",
                "--datauri",
                "--eol"
              ].includes(arg)
            )
              throw new UsageError(`unknown option: ${args[i]}`);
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
              while (i + 1 < args.length && (args[i + 1] === "-" || !args[i + 1]!.startsWith("-")))
                values.push(args[++i]!);
            } else if (arg === "-f" || arg === "--folder") folder = value;
            else if (arg === "-s" || arg === "--string") literal = value;
            else if (arg === "--config") {
              if (!value) throw new UsageError("missing value for --config");
              config = value;
            } else if (arg === "--datauri") {
              if (!["base64", "enc", "unenc"].includes(value))
                throw new UsageError("invalid --datauri");
              datauri = value;
            } else if (arg === "--eol") {
              if (value !== "lf" && value !== "crlf") throw new UsageError("invalid --eol");
              eol = value;
            } else {
              const n = Number.parseInt(value, 10);
              if (!Number.isFinite(n)) throw new UsageError(`invalid ${arg}`);
              if (arg === "--indent") indent = n;
              else precision = Math.min(Math.max(0, n), 20);
            }
          } else {
            operands.push(arg);
          }
        }
        if (showPlugins) {
          await optimize(
            context,
            limits,
            async function* () {},
            { showPlugins: true },
            reserve,
            (bytes) => reserve(bytes, true),
            async (result) => {
              reserve(result.data.length * 3);
              await output(context, new TextEncoder().encode(result.data), "-", limits);
            }
          );
          return { exitCode: 0 };
        }
        const selectedInputs = inputs.length ? inputs : operands;
        if (selectedInputs[0] === "-") {
          selectedInputs.splice(1);
          outputs.splice(1);
        }
        if (selectedInputs.length) literal = undefined;
        let jobs: { input: string; output: string }[] = [];
        const read = inputReader(context, limits, reserve);
        let outputBytes = 0;
        const sources = async function* (configRecursive: boolean, configQuiet: boolean) {
          jobs = await collectInputs(
            context,
            selectedInputs,
            outputs,
            folder,
            recursive || configRecursive,
            exclusions,
            limits,
            async (input) => {
              if (configQuiet) return;
              reserve(3 * (input.length + 26));
              const announcement = `Processing directory '${input}':\n\n`;
              outputBytes += new TextEncoder().encode(announcement).length;
              if (outputBytes > limits.maxOutputBytes)
                throw new UsageError("output byte limit exceeded");
              await writeText(context.stdout, announcement);
            }
          );
          if (literal !== undefined || (!selectedInputs.length && folder === undefined))
            jobs.push({ input: "-", output: outputs[0] ?? "-" });
          for (const job of jobs) {
            try {
              const input = job.input === "-" && (!selectedInputs.length || selectedInputs[0] === "-")
                ? undefined : job.input;
              const source = await read(input, input === undefined ? literal : undefined);
              await yieldTurn(context.signal);
              yield {
                source,
                ...(input !== undefined && { path: input }),
                last: job === jobs.at(-1)
              };
            } finally {
              // The final result is published after the guest exits successfully.
              if (job !== jobs.at(-1)) {
                for (const release of releases) release();
                releases.length = 0;
              }
            }
          }
        };
        let completed = 0;
        await optimize(
          context,
          limits,
          sources,
          {
            ...(config !== undefined && { config }),
            ...(precision !== undefined && { precision }),
            ...(pretty && indent !== undefined && { indent }),
            ...(pretty !== undefined && { pretty }),
            ...(multipass !== undefined && { multipass }),
            ...(datauri !== undefined && { datauri }),
            ...(eol !== undefined && { eol }),
            ...(finalNewline !== undefined && { finalNewline }),
            ...(quiet !== undefined && { quiet }),
            stringInput: literal !== undefined,
            showPlugins: false
          },
          reserve,
          (bytes) => reserve(bytes, true),
          async (result) => {
            const job = jobs[completed++]!;
            context.checkBudget?.();
            // Admit encoding and statistics before any destination mutation.
            reserve(3 * (result.data.length + result.info.length + job.input.length + 4));
            const bytes = new TextEncoder().encode(result.data);
            outputBytes += bytes.length;
            if (outputBytes > limits.maxOutputBytes)
              throw new UsageError("output byte limit exceeded");
            let target = job.output;
            if (target !== "-") {
              if (job.input !== "-" && (await isDirectory(context, target)))
                target = joinPath(target, basename(job.input));
              context.checkBudget?.();
              await mkdirFusePath(context.fs, dirname(pathOf(context, target)), {
                signal: context.signal,
                recursive: true
              });
            }
            const info =
              target !== "-" && result.info
                ? (job.input !== "-" ? `\n${basename(job.input)}:\n` : "") + result.info
                : "";
            outputBytes += new TextEncoder().encode(info).length;
            if (outputBytes > limits.maxOutputBytes)
              throw new UsageError("output byte limit exceeded");
            await output(context, bytes, target, limits);
            if (info) await writeText(context.stdout, info);
          }
        );
        return { exitCode: 0 };
      } catch (error) {
        if (budgetFailure) throw budgetFailure.reason;
        return diagnostic(
          context,
          error instanceof ProgramError ? new UsageError(error.message) : error
        );
      } finally {
        try {
          await operation.close();
        } finally {
          for (const release of [...releases, ...retained]) release();
        }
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

import { PublicDiagnostic, publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { yieldTurn } from "safe-bash-contracts/yield";
import {
  FsError,
  builtInDirectContextExecutors,
  commandRuntimeIdentity,
  withInputByteBudget,
  type CommandDefinition,
  type VirtualShellPlugin,
} from "safe-bash-contracts";
import { diagnostic, pathOf } from "safe-bash-compression-engine/internal";
import { runOperand } from "safe-bash-compression-engine/operand";
import { planOperands } from "safe-bash-compression-engine/files";
import { parseOptions, profiles } from "safe-bash-compression-engine/options";
import { CompressedDataError, UnrecognizedCompressionFormatError } from "safe-bash-compression-engine/errors";
import { DecodedBudget, type CompressionCommandOptions } from "safe-bash-compression-engine/stream";

export type { CompressionCommandOptions } from "safe-bash-compression-engine/stream";

export interface Bzip2Limits {
  readonly maxDecodedBytes: number;
}

export interface Bzip2CommandsOptions extends CompressionCommandOptions {
  readonly replace?: boolean | undefined;
  readonly limits?: Partial<Bzip2Limits> | undefined;
}

export type Bzip2Options = Bzip2CommandsOptions;

export function settings(options: Bzip2CommandsOptions = {}): Bzip2Limits {
  const maxDecodedBytes = options.limits?.maxDecodedBytes ?? options.maxDecodedBytes ?? Infinity;
  if (maxDecodedBytes !== Infinity && (!Number.isSafeInteger(maxDecodedBytes) || maxDecodedBytes < 0)) {
    throw new RangeError("maxDecodedBytes must be a nonnegative safe integer or Infinity");
  }
  return { maxDecodedBytes };
}

const bzip2Profile = profiles.find(p => p.format === "bzip2") ?? {
  format: "bzip2" as const,
  names: ["bzip2", "bunzip2", "bzcat"] as const,
  suffix: ".bz2",
  level: 9,
  minimumLevel: 1,
  keep: false,
};

function createNamedBzip2Command(
  name: "bzip2" | "bunzip2" | "bzcat",
  options: Bzip2CommandsOptions = {}
): CommandDefinition {
  const limits = settings(options);
  const command: CommandDefinition = {
    name,
    description: `${name} block-sorting file compressor`,
    runtimeIdentity: commandRuntimeIdentity,
    execute: withInputByteBudget(async (context) => {
      context.signal.throwIfAborted();
      try {
        const defaults = [context.env.BZIP2 ?? "", context.env.BZIP ?? ""]
          .flatMap(value => value.split(/[ \t\n\r\v\f]+/).filter(Boolean));
        const parsed = parseOptions(name, [...defaults, ...context.args]);
        for (const warning of parsed.bzip2Warnings ?? []) {
          await writeDiagnostic(context.stderr, `${name}: ${warning}\n`, context.signal);
        }
        if (parsed.bzip2License) {
          await writeDiagnostic(context.stderr,
            `${name}, a block-sorting file compressor.  Version 1.1.0-libbz2-rs-sys-0.2.7.\n\n` +
            "   Copyright (C) 1996-2019 by Julian Seward.\n" +
            "   Rust implementation: libbz2-rs-sys, distributed under the bzip2 license.\n\n" +
            "   This program is free software; you can redistribute it and/or modify\n" +
            "   it under the terms set out in the LICENSE file, which is included\n" +
            "   in the bzip2 source distribution.\n\n" +
            "   This program is distributed in the hope that it will be useful,\n" +
            "   but WITHOUT ANY WARRANTY; without even the implied warranty of\n" +
            "   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.\n",
            context.signal);
          return { exitCode: 0 };
        }
        if (parsed.help) {
          await writeDiagnostic(
            context.stderr,
            `Usage: ${name} [OPTION]... [FILE]...\n-c, --stdout, --to-stdout\n-d, --decompress, --uncompress\n-z, --compress\n-k, --keep\n-f, --force\n-t, --test\n-1..-9, --fast, --best\nDefault compression level: ${parsed.level}.\n-v, --verbose (repeat up to four times)\n-V, --version, -L, --license\n--repetitive-fast, --repetitive-best (obsolete; warn and continue)\n-h, --help\nNo FILE or FILE '-' uses stdin; file output uses private VFS staging.\n`,
            context.signal
          );
          return { exitCode: 0 };
        }
        if (parsed.test && parsed.stdout) {
          throw new PublicDiagnostic("-c and -t cannot be used together.");
        }
        const decodedBudget = new DecodedBudget(limits.maxDecodedBytes);
        let exitCode = 0;
        for (const operand of parsed.operands) {
          const label = operand === "-" ? "(stdin)" : operand;
          let planned = false;
          try {
            const plans = await planOperands(context, { ...parsed, operands: [operand] });
            planned = true;
            try {
            for (const plan of plans) {
              const statistics = { inputBytes: 0, outputBytes: 0 };
              const detailed = (parsed.bzip2Verbose ?? 0) >= 2;
              if (detailed) {
                await writeDiagnostic(context.stderr, `  ${label}: ${parsed.decompress ? "" : "\n"}`, context.signal);
                parsed.onBzip2Diagnostic = text => writeDiagnostic(context.stderr, text, context.signal);
              }
              const warned = await runOperand(context, plan, parsed.bzip2Verbose ? { ...parsed, statistics } : parsed, decodedBudget);
              if (parsed.bzip2Verbose) {
                const { inputBytes, outputBytes } = statistics;
                const result = parsed.test ? "ok" : parsed.decompress ? "done"
                  : inputBytes === 0 ? " no data compressed."
                  : ` ${(inputBytes / outputBytes).toFixed(3)}:1, ${(8 * outputBytes / inputBytes).toFixed(3).padStart(6)} bits/byte, ${(100 * (1 - outputBytes / inputBytes)).toFixed(2)}% saved, ${inputBytes} in, ${outputBytes} out.`;
                await writeDiagnostic(context.stderr, `${detailed ? parsed.decompress ? "\n    " : "" : `  ${label}: `}${result}\n`, context.signal);
              }
              if (warned) {
                if (!parsed.quiet) {
                  await diagnostic(context, new PublicDiagnostic(`${plan.source}: decompression OK, trailing garbage ignored`));
                }
              }
            }
            } finally { await Promise.all(plans.map(plan => plan.release())); }
          } catch (error) {
            context.signal.throwIfAborted();
            if (parsed.quiet < 2) {
              const detail = error instanceof FsError && error.code === "ENOENT" && error.path === pathOf(context, operand)
                ? new FsError(error.code) : error;
              await diagnostic(context, new PublicDiagnostic(
                `${operand === "-" ? "(stdin)" : operand}: ${publicDiagnosticMessage(detail, context.onInternalError)}`
              ));
            }
            exitCode = Math.max(exitCode, error instanceof CompressedDataError ? 2
              : error instanceof PublicDiagnostic || error instanceof FsError ? 1 : 3);
            if (planned && error instanceof FsError) break;
            if (decodedBudget.exceeded) break;
            if (parsed.decompress && !parsed.test && error instanceof CompressedDataError &&
                !(error instanceof UnrecognizedCompressionFormatError)) break;
            await yieldTurn(context.signal);
          }
        }
        return { exitCode };
      } catch (error) {
        context.signal.throwIfAborted();
        await diagnostic(context, error);
        return { exitCode: error instanceof PublicDiagnostic || error instanceof FsError ? 1 : 3 };
      }
    }),
  };
  if (options.maxDecodedBytes === undefined && options.limits?.maxDecodedBytes === undefined) {
    builtInDirectContextExecutors.add(command.execute);
  }
  return command;
}

export function createBzip2Command(options: Bzip2CommandsOptions = {}): CommandDefinition {
  return createNamedBzip2Command("bzip2", options);
}

export function createBunzip2Command(options: Bzip2CommandsOptions = {}): CommandDefinition {
  return createNamedBzip2Command("bunzip2", options);
}

export function createBzcatCommand(options: Bzip2CommandsOptions = {}): CommandDefinition {
  return createNamedBzip2Command("bzcat", options);
}

export function createBzip2Commands(options: Bzip2CommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze(
    bzip2Profile.names.map(name => createNamedBzip2Command(name as "bzip2" | "bunzip2" | "bzcat", options))
  );
}

export function bzip2Commands(options: Bzip2CommandsOptions = {}): VirtualShellPlugin {
  const commands = createBzip2Commands(options);
  return {
    name: "bzip2-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}

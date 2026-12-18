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

const recoveryAdvice = "\nYou can use the `bzip2recover' program to attempt to recover\n" +
  "data from undamaged sections of corrupted files.\n\n";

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
            `Usage: ${name} [OPTION]... [FILE]...\n` +
            "  -c, --stdout, --to-stdout          write to standard output\n" +
            "  -d, --decompress, --uncompress     decompress\n" +
            "  -z, --compress                    compress\n" +
            "  -k, --keep                        keep input files\n" +
            "  -f, --force                       overwrite output; pass through non-bzip2 input\n" +
            "  -t, --test                        test compressed file integrity\n" +
            "  -s, --small                       reduce memory; compress with at most 200k blocks\n" +
            "  -q, --quiet                       suppress noncritical messages\n" +
            "  -v, --verbose                     show details; repeat up to four times\n" +
            "  -1..-9, --fast, --best             use 100k..900k blocks; fast = -1, best = -9\n" +
            "  -V, --version, -L, --license       show codec version and license\n" +
            "  --repetitive-fast, --repetitive-best  obsolete; warn and continue\n" +
            "  -h, --help                        show this help\n\n" +
            `Default compression level: ${parsed.level}.\n` +
            "bzip2 compresses; bunzip2 decompresses; bzcat decompresses to stdout.\n" +
            "BZIP2, then BZIP supply whitespace-separated defaults before command-line arguments.\n" +
            "No FILE or FILE '-' uses stdin. Short flags may be combined, as in -kv9.\n",
            context.signal
          );
          return { exitCode: 0 };
        }
        if (parsed.test && parsed.stdout) {
          throw new PublicDiagnostic("-c and -t cannot be used together.");
        }
        const decodedBudget = new DecodedBudget(limits.maxDecodedBytes);
        let exitCode = 0;
        let testFailed = false;
        for (const operand of parsed.operands) {
          const label = operand === "-" ? "(stdin)" : operand;
          let planned = false;
          let output = "(stdout)";
          try {
            const plans = await planOperands(context, { ...parsed, operands: [operand] });
            planned = true;
            try {
            for (const plan of plans) {
              if (plan.destination) {
                output = operand.slice(0, operand.lastIndexOf("/") + 1) +
                  plan.destination.slice(plan.destination.lastIndexOf("/") + 1);
              }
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
            if (error instanceof CompressedDataError) {
              let message: string;
              if (parsed.test) {
                testFailed = true;
                const prefix = (parsed.bzip2Verbose ?? 0) >= 2 ? ""
                  : parsed.bzip2Verbose ? `  ${label}: ` : `${name}: ${label}: `;
                message = prefix + (error instanceof UnrecognizedCompressionFormatError ? error.message
                  : error.message === "unexpected end of file" ? "file ends unexpectedly"
                  : "data integrity (CRC) error in data") + "\n";
              } else if (error instanceof UnrecognizedCompressionFormatError) {
                message = (parsed.bzip2Verbose ?? 0) >= 2 ? "not a bzip2 file.\n"
                  : `${name}: ${label} is not a bzip2 file.\n`;
              } else {
                const truncated = error.message === "unexpected end of file";
                // There is no ambient libc errno in the VFS to append after EOF.
                message = truncated ? parsed.quiet ? ""
                  : `\n${name}: Compressed file ends unexpectedly;\n\tperhaps it is corrupted?\n`
                  : `\n${name}: Data integrity error when decompressing.\n`;
                if (!parsed.quiet) {
                  message += `\tInput file = ${label}, output file = ${output}\n` +
                    "\nIt is possible that the compressed file(s) have become corrupted.\n" +
                    "You can use the -tvv option to test integrity of such files.\n" + recoveryAdvice;
                }
              }
              if (message) await writeDiagnostic(context.stderr, message, context.signal);
            } else if (error instanceof FsError && !planned &&
                ["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ELOOP"].includes(error.code) &&
                (error.path === undefined || error.path === pathOf(context, operand))) {
              const reason = publicDiagnosticMessage(new FsError(error.code)).slice(error.code.length + 2);
              await writeDiagnostic(context.stderr,
                `${name}: Can't open input${parsed.test ? "" : " file"} ${operand}: ${reason.charAt(0).toUpperCase()}${reason.slice(1)}.\n`,
                context.signal);
            } else if (error instanceof FsError && planned) {
              const reason = error.message.slice(error.code.length + 2);
              await writeDiagnostic(context.stderr,
                `\n${name}: I/O or other error, bailing out.  Possible reason follows.\n` +
                `${name}: ${reason.charAt(0).toUpperCase()}${reason.slice(1)}\n` +
                (parsed.quiet ? "" : `\tInput file = ${label}, output file = ${output}\n`), context.signal);
            } else {
              await diagnostic(context, new PublicDiagnostic(
                `${label}: ${publicDiagnosticMessage(error, context.onInternalError)}`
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
        if (testFailed && !parsed.quiet) {
          await writeDiagnostic(context.stderr, recoveryAdvice, context.signal);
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

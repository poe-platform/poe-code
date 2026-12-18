import { statFusePath, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { getEnvironmentValue, setEnvironmentValue, shellValueByteLength, shellValueBytes, shellValueFromBytes } from "safe-bash-contracts/value";
import type { CommandDefinition, CommandHandler } from "safe-bash-contracts";
import { FsError, getCommandArguments } from "safe-bash-contracts";
import { quoteShellOperand, writeDiagnostic } from "safe-bash-contracts/escaping";
import { builtInDirectContextExecutors, diagnostic, encoder, output, pathOf, UsageError, value } from "safe-bash-io-engine/internal";
import { EnvProcessSignals, EnvSignalError, EnvSplitError, parseEnvOptions, quoteEnvArgument, type EnvSplitLimits } from "safe-bash-io-engine/commands/env-split";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import type { VirtualShellPlugin } from "safe-bash-contracts";
export interface EnvLimits { readonly maxArgumentBytes: number; }
export interface EnvCommandsOptions { readonly envSplitLimits?: EnvSplitLimits | undefined; readonly replace?: boolean; readonly execute?: CommandHandler; readonly limits?: Partial<EnvLimits>; }
export function createEnvCommand(options: EnvCommandsOptions = {}): CommandDefinition {
 const execute: CommandHandler = options.execute ?? (async context => { throw new FsError("ENOTSUP", { path: context.command }); });
 const max = options.limits?.maxArgumentBytes ?? Infinity; if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1)) throw new RangeError("maxArgumentBytes must be positive");
 const definition: CommandDefinition = { name: "env", async execute(context) {
  let releaseEnvironment: (() => void) | undefined;
  let admitting = false;
  try {
  context.signal.throwIfAborted();
  if (max !== Infinity) { let bytes = 0; for (const value of getCommandArguments(context).values) { bytes += shellValueByteLength(value); if (bytes > max) throw new FsError("EFBIG", { message: "argument byte limit exceeded" }); } }
      const argumentValues = getCommandArguments(context);
      let parsed: Awaited<ReturnType<typeof parseEnvOptions>>;
      let debug = false;
      let env: Record<string, string>;
      let names: string[];
      let offset = 0;
      let cwd = context.cwd;
      let argv0: string | undefined;
      let processSignals = context.processSignals;
      try {
        parsed = await parseEnvOptions(argumentValues.args, context.env, context.signal, argumentValues, options.envSplitLimits,
          message => writeDiagnostic(context.stderr, message, context.signal));
        for (const information of ["help", "version"]) if (parsed.flags.has(information)) {
          await output(context, gnuInformationSync("env", [`--${information}`])!);
          return { exitCode: 0 };
        }
        // Reserve the construction upper bound before creating maps, key lists,
        // assignment slices, or raw value copies. Inherited names/values are shared.
        if (context.memoryBudget) {
          let bytes = 128; // Environment object and ordered-name array headers.
          if (!parsed.flags.has("i")) for (const name in context.env) {
            if (Object.hasOwn(context.env, name)) bytes += 192; // Binding, byte accessor, and name slot.
          }
          for (let index = 0; parsed.operands[index]?.includes("="); index++) {
            const assignment = parsed.operands[index]!;
            bytes += 192 + assignment.length * 2; // Binding and sliced name/value text.
            const operand = parsed.operandValues!.values[index]!;
            // Full argument scratch plus owned value bytes and decoded text.
            if (typeof operand !== "string") bytes += 128 + shellValueByteLength(operand) * 4;
          }
          admitting = true;
          releaseEnvironment = context.memoryBudget.reserve(bytes);
          admitting = false;
          context.signal.throwIfAborted();
        }
        debug = parsed.flags.has("v");
        if (debug && parsed.flags.has("i")) await writeDiagnostic(context.stderr, "cleaning environ\n", context.signal);
        env = Object.create(null) as Record<string, string>;
        if (!parsed.flags.has("i")) {
          for (const name in context.env) {
            if (Object.hasOwn(context.env, name)) setEnvironmentValue(env, name, getEnvironmentValue(context.env, name)!);
          }
          for (const name of parsed.values.get("u") ?? []) {
            if (!name || name.includes("=") || name.includes("\0")) throw new UsageError(`cannot unset '${name}': Invalid argument`);
            if (debug) await writeDiagnostic(context.stderr, `unset:    ${name}\n`, context.signal);
            delete env[name];
          }
        }
        names = Object.keys(env);
        while (parsed.operands[offset]?.includes("=")) {
          const assignment = parsed.operands[offset++]!;
          const equals = assignment.indexOf("=");
          const name = assignment.slice(0, equals);
          if (name.includes("\0")) throw new UsageError("invalid environment variable name");
          const content = assignment.slice(equals + 1);
          if (content.includes("\0")) throw new UsageError("environment values cannot contain NUL");
          if (debug) await writeDiagnostic(context.stderr, `setenv:   ${assignment}\n`, context.signal);
          if (!Object.hasOwn(env, name)) names.push(name);
          const operand = parsed.operandValues!.values[offset - 1]!;
          if (typeof operand === "string") setEnvironmentValue(env, name, content);
          else {
            const bytes = parsed.operandValues!.bytes(offset - 1)!;
            setEnvironmentValue(env, name, shellValueFromBytes(bytes.subarray(bytes.indexOf(61) + 1)));
          }
        }
        if (offset < parsed.operands.length && parsed.flags.has("0")) throw new UsageError("cannot specify --null with a command");
        if (offset < parsed.operands.length && (parsed.signalOptions !== undefined || parsed.flags.has("list-signal-handling"))) {
          const handling = new EnvProcessSignals(parsed.signalOptions, processSignals);
          processSignals = handling;
          if (debug) await writeDiagnostic(context.stderr, handling.debug, context.signal);
          if (parsed.flags.has("list-signal-handling")) await writeDiagnostic(context.stderr, handling.report(), context.signal);
        }
        const directory = value(parsed, "C");
        argv0 = value(parsed, "a");
        if (offset === parsed.operands.length && (directory !== undefined || argv0 !== undefined)) {
          await writeDiagnostic(context.stderr, `${context.command}: must specify command with ${directory !== undefined ? "--chdir (-C)" : "--argv0 (-a)"}\n`, context.signal);
          return { exitCode: 125 };
        }
        if (directory !== undefined) {
          if (debug) await writeDiagnostic(context.stderr, `chdir:    ${quoteShellOperand(directory)}\n`, context.signal);
          cwd = pathOf(context, directory);
          if ((await statFusePath(context.fs, cwd, { signal: context.signal })).type !== "directory") throw new FsError("ENOTDIR", { path: cwd });
          cwd = await realpathFusePath(context.fs, cwd, { signal: context.signal });
        }
        if (argv0?.includes("\0")) throw new UsageError("argv0 cannot contain NUL");
      } catch (error) {
        if (admitting) throw error;
        context.signal.throwIfAborted();
        if (error instanceof EnvSignalError || error instanceof EnvSplitError || error instanceof UsageError || error instanceof FsError) {
          await writeDiagnostic(context.stderr, `${context.command}: ${(error as Error).message}\n`, context.signal);
          return { exitCode: 125 };
        }
        throw error;
      }
      if (offset < parsed.operands.length) {
        if (debug) {
          if (argv0 !== undefined) await writeDiagnostic(context.stderr, `argv0:     ${quoteShellOperand(argv0)}\n`, context.signal);
          await writeDiagnostic(context.stderr, `executing: ${parsed.operands[offset]}\n`, context.signal);
          for (let index = offset; index < parsed.operands.length; index++) {
            await writeDiagnostic(context.stderr, `   arg[${index - offset}]= ${quoteEnvArgument(index === offset && argv0 !== undefined ? argv0 : parsed.operandValues!.bytes(index)!)}\n`, context.signal);
          }
        }
        const childArguments = parsed.operandValues!.slice(offset + 1);
        try {
          if (context.invoke) return await context.invoke(parsed.operands[offset]!, childArguments.args, {
            argumentValues: childArguments, externalInvocation: true,
            ...(processSignals === undefined ? {} : { processSignals }),
            ...(argv0 === undefined ? {} : { argv0 }),
            env, replaceEnv: true, cwd, stdin: context.stdin, stdout: context.stdout, stderr: context.stderr,
            ...(context.stdinIsDefault === undefined ? {} : { stdinIsDefault: context.stdinIsDefault }),
          });
          return await execute({ ...context, argv0, processSignals, command: parsed.operands[offset]!, args: childArguments.args, argumentValues: childArguments, env, cwd });
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code === "EPIPE") throw error;
          await writeDiagnostic(context.stderr, `${context.command}: ${error.message}\n`, context.signal);
          return { exitCode: error.code === "ENOENT" ? 127 : 126 };
        }
      }
      for (const name of names) {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        const content = getEnvironmentValue(env, name)!;
        const nameBytes = shellValueByteLength(name);
        const valueBytes = shellValueByteLength(content);
        const length = nameBytes + valueBytes + 2;
        const release = context.memoryBudget?.reserve(length + valueBytes);
        try {
          context.signal.throwIfAborted();
          const bytes = new Uint8Array(length);
          encoder.encodeInto(name, bytes);
          bytes[nameBytes] = 61;
          bytes.set(shellValueBytes(content), nameBytes + 1);
          bytes[length - 1] = parsed.flags.has("0") ? 0 : 10;
          await output(context, bytes);
        } finally { release?.(); }
      }
      return { exitCode: 0 };
  } catch (error) {
    if (admitting) throw error;
    context.signal.throwIfAborted();
    if (error instanceof FsError && error.code === "EPIPE") return { exitCode: 141 };
    await diagnostic(context, error);
    return { exitCode: error instanceof UsageError ? 2 : 1 };
  } finally {
    releaseEnvironment?.();
  }
 } };
 builtInDirectContextExecutors.add(definition.execute);
 return definition;
}
export function createEnvCommands(options: EnvCommandsOptions = {}): readonly CommandDefinition[] { return [createEnvCommand(options)]; }
export function envCommands(options: EnvCommandsOptions = {}): VirtualShellPlugin { const commands = createEnvCommands(options); return { name: "env-commands", setup(host) { if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`); for (const command of commands) host.commands.register(command, {replace: options.replace ?? false}); } }; }

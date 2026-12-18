import { statFusePath, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { getEnvironmentValue, setEnvironmentValue, shellValueByteLength, shellValueBytes, shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import type { CommandDefinition, CommandHandler } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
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
  let budgetFailure: { reason: unknown } | undefined;
  let work = 0;
  const checkBudget = () => {
    if (budgetFailure) throw budgetFailure.reason;
    context.signal.throwIfAborted();
    try { context.checkBudget?.(); }
    catch (reason) { budgetFailure = { reason }; throw reason; }
  };
  const checkpoint = async (amount = 1) => {
    checkBudget();
    work += amount;
    if (work >= 256) {
      work = 0;
      await yieldTurn();
      checkBudget();
    }
  };
  const byteLength = async (value: ShellValue): Promise<number> => {
    if (typeof value !== "string") { checkBudget(); return shellValueByteLength(value); }
    let bytes = 0;
    for (let offset = 0; offset < value.length;) {
      await checkpoint(Math.min(4096, value.length - offset));
      let end = Math.min(offset + 4096, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      bytes += shellValueByteLength(value.slice(offset, end));
      offset = end;
    }
    return bytes;
  };
  const find = async (text: string, character: string): Promise<number> => {
    for (let offset = 0; offset < text.length; offset += 4096) {
      await checkpoint(Math.min(4096, text.length - offset));
      const index = text.slice(offset, offset + 4096).indexOf(character);
      if (index >= 0) return offset + index;
    }
    return -1;
  };
  const trace = async (message: string) => {
    for (let offset = 0; offset < message.length;) {
      await checkpoint(Math.min(4096, message.length - offset));
      let end = Math.min(offset + 4096, message.length);
      const last = message.charCodeAt(end - 1);
      if (end < message.length && last >= 0xd800 && last <= 0xdbff) end--;
      await writeDiagnostic(context.stderr, message.slice(offset, end), context.signal);
      offset = end;
    }
  };
  try {
  checkBudget();
  if (max !== Infinity) { let bytes = 0; for (const value of getCommandArguments(context).values) { await checkpoint(); bytes += await byteLength(value); if (bytes > max) throw new FsError("EFBIG", { message: "argument byte limit exceeded" }); } }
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
          trace, checkBudget);
        for (const information of ["help", "version"]) if (parsed.flags.has(information)) {
          checkBudget();
          await output(context, gnuInformationSync("env", [`--${information}`])!);
          return { exitCode: 0 };
        }
        // Reserve the construction upper bound before creating maps, key lists,
        // assignment slices, or raw value copies. Inherited names/values are shared.
        if (context.memoryBudget) {
          let bytes = 256; // Environment, ordered-name array, and child enumeration proxy.
          if (!parsed.flags.has("i")) for (const name in context.env) {
            await checkpoint();
            if (Object.hasOwn(context.env, name)) bytes += 192; // Binding, byte accessor, and name slot.
          }
          for (let index = 0; index < parsed.operands.length && await find(parsed.operands[index]!, "=") >= 0; index++) {
            await checkpoint();
            const assignment = parsed.operands[index]!;
            bytes += 192 + assignment.length * 2; // Binding and sliced name/value text.
            const operand = parsed.operandValues!.values[index]!;
            // Full argument scratch plus owned value bytes and decoded text.
            if (typeof operand !== "string") bytes += 128 + shellValueByteLength(operand) * 4;
          }
          checkBudget();
          admitting = true;
          releaseEnvironment = context.memoryBudget.reserve(bytes);
          admitting = false;
          checkBudget();
        }
        debug = parsed.flags.has("v");
        if (debug && parsed.flags.has("i")) await trace("cleaning environ\n");
        env = Object.create(null) as Record<string, string>;
        names = [];
        if (!parsed.flags.has("i")) {
          for (const name in context.env) {
            await checkpoint();
            if (Object.hasOwn(context.env, name)) {
              setEnvironmentValue(env, name, getEnvironmentValue(context.env, name)!);
              names.push(name);
            }
          }
          for (const name of parsed.values.get("u") ?? []) {
            await checkpoint();
            if (!name || await find(name, "=") >= 0 || await find(name, "\0") >= 0) throw new UsageError(`cannot unset '${name}': Invalid argument`);
            if (debug) await trace(`unset:    ${name}\n`);
            delete env[name];
          }
        }
        let retained = 0;
        for (const name of names) {
          await checkpoint();
          if (Object.hasOwn(env, name)) names[retained++] = name;
        }
        names.length = retained;
        while (offset < parsed.operands.length) {
          await checkpoint();
          const assignment = parsed.operands[offset]!;
          const equals = await find(assignment, "=");
          if (equals < 0) break;
          offset++;
          const name = assignment.slice(0, equals);
          if (await find(name, "\0") >= 0) throw new UsageError("invalid environment variable name");
          const content = assignment.slice(equals + 1);
          if (await find(content, "\0") >= 0) throw new UsageError("environment values cannot contain NUL");
          if (debug) await trace(`setenv:   ${assignment}\n`);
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
          if (debug) await trace(handling.debug);
          if (parsed.flags.has("list-signal-handling")) await trace(handling.report());
        }
        const directory = value(parsed, "C");
        argv0 = value(parsed, "a");
        if (offset === parsed.operands.length && (directory !== undefined || argv0 !== undefined)) {
          await trace(`${context.command}: must specify command with ${directory !== undefined ? "--chdir (-C)" : "--argv0 (-a)"}\n`);
          return { exitCode: 125 };
        }
        if (directory !== undefined) {
          if (debug) await trace(`chdir:    ${quoteShellOperand(directory)}\n`);
          await checkpoint();
          cwd = pathOf(context, directory);
          if ((await statFusePath(context.fs, cwd, { signal: context.signal })).type !== "directory") throw new FsError("ENOTDIR", { path: cwd });
          checkBudget();
          cwd = await realpathFusePath(context.fs, cwd, { signal: context.signal });
        }
        if (argv0 !== undefined && await find(argv0, "\0") >= 0) throw new UsageError("argv0 cannot contain NUL");
      } catch (error) {
        if (budgetFailure) throw budgetFailure.reason;
        if (admitting) throw error;
        context.signal.throwIfAborted();
        if (error instanceof EnvSignalError || error instanceof EnvSplitError || error instanceof UsageError || error instanceof FsError) {
          await trace(`${context.command}: ${(error as Error).message}\n`);
          return { exitCode: 125 };
        }
        throw error;
      }
      if (offset < parsed.operands.length) {
        if (debug) {
          if (argv0 !== undefined) await trace(`argv0:     ${quoteShellOperand(argv0)}\n`);
          await trace(`executing: ${parsed.operands[offset]}\n`);
          for (let index = offset; index < parsed.operands.length; index++) {
            await checkpoint();
            const argument = index === offset && argv0 !== undefined ? encoder.encode(argv0) : parsed.operandValues!.bytes(index)!;
            let quoted = "'";
            for (let offset = 0; offset < argument.length; offset += 4096) {
              await checkpoint(Math.min(4096, argument.length - offset));
              quoted += quoteEnvArgument(argument.subarray(offset, offset + 4096)).slice(1, -1);
            }
            await trace(`   arg[${index - offset}]= ${quoted}'\n`);
          }
        }
        await checkpoint();
        // Ordinary objects sort numeric keys. Reuse the admitted name list so
        // child enumeration preserves assignment order without copying values.
        env = new Proxy(env, { ownKeys: () => names });
        const childArguments = parsed.operandValues!.slice(offset + 1);
        try {
          checkBudget();
          if (context.invoke) return await context.invoke(parsed.operands[offset]!, childArguments.args, {
            argumentValues: childArguments, externalInvocation: true,
            ...(processSignals === undefined ? {} : { processSignals }),
            ...(argv0 === undefined ? {} : { argv0 }),
            env, replaceEnv: true, cwd, stdin: context.stdin, stdout: context.stdout, stderr: context.stderr,
            ...(context.stdinIsDefault === undefined ? {} : { stdinIsDefault: context.stdinIsDefault }),
          });
          return await execute({ ...context, checkBudget, argv0, processSignals, command: parsed.operands[offset]!, args: childArguments.args, argumentValues: childArguments, env, cwd });
        } catch (error) {
          if (budgetFailure) throw budgetFailure.reason;
          context.signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code === "EPIPE") throw error;
          await trace(`${context.command}: ${error.message}\n`);
          return { exitCode: error.code === "ENOENT" ? 127 : 126 };
        }
      }
      for (const name of names) {
        await checkpoint();
        const content = getEnvironmentValue(env, name)!;
        const nameBytes = await byteLength(name);
        const valueBytes = await byteLength(content);
        const length = nameBytes + valueBytes + 2;
        const release = context.memoryBudget?.reserve(length + valueBytes);
        try {
          checkBudget();
          const bytes = new Uint8Array(length);
          encoder.encodeInto(name, bytes);
          bytes[nameBytes] = 61;
          if (typeof content === "string") encoder.encodeInto(content, bytes.subarray(nameBytes + 1));
          else bytes.set(shellValueBytes(content), nameBytes + 1);
          bytes[length - 1] = parsed.flags.has("0") ? 0 : 10;
          for (let offset = 0; offset < bytes.length; offset += 4096) {
            await checkpoint(Math.min(4096, bytes.length - offset));
            await output(context, bytes.subarray(offset, offset + 4096));
          }
        } finally { release?.(); }
      }
      return { exitCode: 0 };
  } catch (error) {
    if (budgetFailure) throw budgetFailure.reason;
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

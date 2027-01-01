import { getCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { concatShellValues, getEnvironmentValue, shellValueByteLength, shellValueBytes, type ShellValue } from "safe-bash-contracts/value";
import { checkSize, command, CommandFailure, emit, timeEnvExecutorSettings, type Settings } from "safe-bash-calendar-engine/time-env/shared";

export function createPrintenvWithSettings(configuration: Settings): CommandDefinition {
  return command("printenv", configuration, async context => {
    let separator = "\n";
    let offset = 0;
    for (; offset < context.args.length; offset++) {
      context.checkBudget?.();
      const argument = context.args[offset]!;
      if (argument === "--") { offset++; break; }
      if (argument.startsWith("--") && "--help".startsWith(argument)) {
        await emit(context, "Usage: printenv [-0|--null] [--] [NAME ...]\nPrint only the virtual command environment.\n", configuration.limits, 2);
        return 0;
      }
      if (argument.startsWith("--") && "--version".startsWith(argument)) {
        await emit(context, "printenv (safe-bash virtual command)\n", configuration.limits, 2);
        return 0;
      }
      if ((argument.startsWith("--") && "--null".startsWith(argument)) || /^-0+$/.test(argument)) { separator = "\0"; continue; }
      if (argument.startsWith("-") && argument !== "-") throw new CommandFailure(`invalid option: ${argument}`, 2);
      break;
    }
    const arguments_ = getCommandArguments(context);
    const lines: ShellValue[] = [];
    let total = 0;
    let missing = false;
    const append = (value: ShellValue, prefix = ""): void => {
      total += shellValueByteLength(prefix) + shellValueByteLength(value) + 1;
      checkSize(total, configuration.limits.maxOutputBytes, "output");
      lines.push(prefix, value, separator);
    };
    if (offset < context.args.length) {
      for (let index = offset; index < context.args.length; index++) {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        const name = context.args[index]!;
        const operand = arguments_.values[index]!;
        if (typeof operand !== "string") {
          const bytes = shellValueBytes(operand);
          const encodedName = shellValueBytes(name);
          // A replacement character introduced by decoding is not a literal key.
          if (bytes.length !== encodedName.length || !bytes.every((byte, index) => byte === encodedName[index])) {
            missing = true;
            continue;
          }
        }
        const value = Object.hasOwn(context.env, name) ? getEnvironmentValue(context.env, name) : undefined;
        if (name === "" || name.includes("=") || value === undefined) missing = true;
        else append(value);
      }
    } else {
      const keys = Object.getOwnPropertyNames(context.env);
      checkSize(keys.length, configuration.limits.maxEnvironmentEntries, "environment entry");
      for (const name of keys) {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        append(getEnvironmentValue(context.env, name)!, `${name}=`);
      }
    }
    const bytes = shellValueBytes(concatShellValues(lines));
    await emit(context, bytes, configuration.limits, 2);
    return missing ? 1 : 0;
  });
}

export function evalSyncPrintenv(
  args: readonly ShellValue[],
  exportedNames: ReadonlySet<string>,
  variables: Readonly<Record<string, string | undefined>>,
  execFn?: unknown,
): string | undefined {
  if (!args.every((argument): argument is string => typeof argument === "string")) return undefined;
  const cfg = execFn ? timeEnvExecutorSettings.get(execFn as never) : undefined;
  if (execFn && !cfg) return undefined;
  let separator = "\n";
  let offset = 0;
  for (; offset < args.length; offset++) {
    const arg = args[offset]!;
    if (arg === "--") {
      offset++;
      break;
    }
    if ((arg.startsWith("--") && "--null".startsWith(arg)) || /^-0+$/.test(arg)) {
      separator = "\0";
      continue;
    }
    if (arg.startsWith("-")) return undefined;
    break;
  }
  const names = args.slice(offset);
  const out: string[] = [];
  if (names.length > 0) {
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      if (name === "" || name.includes("=") || !exportedNames.has(name)) return undefined;
      const val = variables[name];
      if (typeof val !== "string") return undefined;
      out.push(val);
    }
  } else {
    for (const name of exportedNames) {
      const val = variables[name];
      if (typeof val === "string") out.push(`${name}=${val}`);
    }
  }
  return out.length === 0 ? "" : out.map(x => x + separator).join("");
}

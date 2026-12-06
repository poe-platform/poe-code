import { pwdBuiltinHelp } from "../shell/pwd-help.js";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { concatBytes, equalBytes } from "../byte-encoding.js";
import { writeDiagnostic } from "../escaping.js";
import { FsError, getCommandArguments, type CommandContext, type CommandDefinition, type CommandHandler, type CommandResult } from "../contracts/index.js";
import { define, escapeBytes, output, requireOperands, UsageError } from "./internal.js";
import { assertCommandRequirements } from "../contracts/command-requirements.js";
import { pwdRequirements } from "./portable-requirements.js";

import { printfCommand } from "./printf/index.js";
export { formatPrintf, printfCommand } from "./printf/index.js";

const utf8Encoder = new TextEncoder();

export const defaultEchoExecutors = new WeakSet<CommandHandler>();

export function basicCommands(): CommandDefinition[] {
  return [
    define("true", () => ({ exitCode: 0 })),
    define("false", () => ({ exitCode: 1 })),
    define("echo", async (context) => {
      const arguments_ = getCommandArguments(context);
      const external = (context as { externalInvocation?: boolean }).externalInvocation === true;
      const posix = external && context.env.POSIXLY_CORRECT !== undefined;
      let newline = true;
      let escapes = !external && (context as { xpgEcho?: boolean }).xpgEcho === true;
      let offset = 0;
      while ((!posix || arguments_.args[0] === "-n") && /^-[neE]+$/u.test(arguments_.args[offset] ?? "")) {
        for (const flag of arguments_.args[offset]!.slice(1)) {
          if (flag === "n") newline = false;
          else escapes = flag === "e";
        }
        offset++;
      }
      if (posix) escapes = true;
      const joined = arguments_.slice(offset).join(" ");
      const text = typeof joined === "string" ? joined : arguments_.withValues([joined]).bytes(0)!;
      if (escapes) {
        const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C.UTF-8";
        const escaped = escapeBytes(text, true, external, external ? undefined : {
          utf8: locale !== "C" && locale !== "POSIX",
          missingDigit() {},
        });
        if (escaped.stop) newline = false;
        if (newline) {
          const withNewline = new Uint8Array(escaped.bytes.byteLength + 1);
          withNewline.set(escaped.bytes);
          withNewline[escaped.bytes.byteLength] = 10;
          await output(context, withNewline);
        } else {
          await output(context, escaped.bytes);
        }
      } else if (typeof text === "string") {
        await output(context, newline ? `${text}\n` : text);
      } else if (newline) {
        const withNewline = new Uint8Array(text.byteLength + 1);
        withNewline.set(text);
        withNewline[text.byteLength] = 10;
        await output(context, withNewline);
      } else {
        await output(context, text);
      }
      return { exitCode: 0 };
    }),
    define("pwd", async (context) => {
      const external = (context as { externalInvocation?: boolean }).externalInvocation === true;
      const name = context.argv0 ?? "pwd";
      let mode: "physical" | "logical" = external && context.env.POSIXLY_CORRECT === undefined ? "physical" : "logical";
      let ignored = false;
      for (let index = 0; index < context.args.length; index++) {
        const arg = context.args[index]!;
        if (arg === "--") { ignored ||= index + 1 < context.args.length; break; }
        if (!arg.startsWith("-") || arg === "-") {
          ignored = true;
          if (!external || context.env.POSIXLY_CORRECT !== undefined) break;
          continue;
        }
        if (!external && arg === "--help") {
          await output(context, pwdBuiltinHelp);
          return { exitCode: 2 };
        }
        if (external && arg.startsWith("--")) {
          const key = arg.slice(2).split("=", 1)[0]!;
          const option = ["logical", "physical", "help", "version"].find(value => key && value.startsWith(key));
          if (option && !arg.includes("=")) {
            if (option === "help" || option === "version") {
              await output(context, gnuInformationSync("pwd", [`--${option}`], true)!);
              return { exitCode: 0 };
            }
            mode = option === "physical" ? "physical" : "logical";
            continue;
          }
          const message = option ? `option '--${option}' doesn't allow an argument` : `unrecognized option '${arg}'`;
          await writeDiagnostic(context.stderr, `${name}: ${message}\nTry '${name} --help' for more information.\n`, context.signal);
          return { exitCode: 1 };
        }
        for (const flag of arg.slice(1)) {
          if (flag !== "L" && flag !== "P") {
            if (!external) throw new UsageError(`-${flag}: invalid option\npwd: usage: pwd [-LP]`);
            await writeDiagnostic(context.stderr, `${name}: invalid option -- '${flag}'\nTry '${name} --help' for more information.\n`, context.signal);
            return { exitCode: 1 };
          }
          mode = flag === "P" ? "physical" : "logical";
        }
      }
      if (external && ignored) await writeDiagnostic(context.stderr, `${name}: ignoring non-option arguments\n`, context.signal);
      const requiredMode = external ? "physical" : mode;
      assertCommandRequirements(context, pwdRequirements, [requiredMode]);
      if (requiredMode === "physical" && context.fs.capabilitiesFor) assertCommandRequirements(context, pwdRequirements, [requiredMode],
        await context.fs.capabilitiesFor(context.cwd, { signal: context.signal }));
      let directory = context.cwd;
      if (requiredMode === "physical") {
        try { directory = await context.fs.realpath(context.cwd, { signal: context.signal }); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
          const message = external ? "couldn't find directory entry in '..' with matching i-node"
            : "error retrieving current directory: getcwd: cannot access parent directories: No such file or directory";
          await writeDiagnostic(context.stderr, `${name}: ${message}\n`, context.signal);
          return { exitCode: 1 };
        }
      }
      context.signal.throwIfAborted();
      if (external && mode === "logical") {
        const logical = context.env.PWD;
        if (logical?.startsWith("/") && !logical.split("/").some(component => component === "." || component === "..")) {
          try {
            if (await context.fs.realpath(logical, { signal: context.signal }) === directory) directory = logical;
          } catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof FsError) || !["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(error.code)) throw error;
          }
        }
      }
      await output(context, `${directory}\n`);
      return { exitCode: 0 };
    }),
    define("basename", pathName, 1, 1),
    define("dirname", pathName, 1, 1),
    printfCommand,
  ].map(command => {
    if (command.name === "echo") defaultEchoExecutors.add(command.execute);
    return { ...command, filesystemRequirements: command.name === "pwd" ? pwdRequirements : [] };
  });
}

async function pathName(context: CommandContext): Promise<CommandResult> {
  const argv = getCommandArguments(context);
  const base = context.command === "basename";
  const names = base ? ["multiple", "suffix", "zero", "help", "version"] : ["zero", "help", "version"];
  const usage = async (...message: (string | Uint8Array)[]) => {
    const parts = [context.command + ": ", ...message, `\nTry '${context.command} --help' for more information.\n`];
    await output({ ...context, stdout: context.stderr }, concatBytes(parts.map(p => typeof p === "string" ? utf8Encoder.encode(p) : p)));
    return { exitCode: 1 };
  };
  const operands: number[] = [];
  let suffix: Uint8Array | undefined;
  let ended = false, multiple = false, zero = false;
  for (let i = 0; i < argv.args.length; i++) {
    const arg = argv.args[i]!;
    if (ended || arg === "-" || !arg.startsWith("-")) {
      operands.push(i);
      ended ||= base || context.env.POSIXLY_CORRECT !== undefined;
    } else if (arg === "--") {
      ended = true;
    } else if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const prefix = arg.slice(2, equals < 0 ? undefined : equals);
      if (!prefix) return usage("option '", argv.bytes(i)!, `' is ambiguous; possibilities: '--${names.join("' '--")}'`);
      const name = names.find(n => n.startsWith(prefix));
      if (!name) return usage("unrecognized option '", argv.bytes(i)!, "'");
      if (name === "suffix") {
        suffix = equals < 0 ? argv.bytes(++i) : argv.bytes(i)!.subarray(equals + 1);
        if (!suffix) return usage("option '--suffix' requires an argument");
        multiple = true;
      } else if (equals >= 0) return usage(`option '--${name}' doesn't allow an argument`);
      else if (name === "zero") zero = true;
      else if (name === "multiple") multiple = true;
      else {
        await output(context, gnuInformationSync(context.command, [`--${name}`])!);
        return { exitCode: 0 };
      }
    } else {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j];
        if (flag === "z") zero = true;
        else if (base && flag === "a") multiple = true;
        else if (base && flag === "s") {
          suffix = j + 1 < arg.length ? argv.bytes(i)!.subarray(j + 1) : argv.bytes(++i);
          if (!suffix) return usage("option requires an argument -- 's'");
          multiple = true;
          break;
        } else return usage("invalid option -- '", argv.bytes(i)!.subarray(j, j + 1), "'");
      }
    }
  }
  if (!operands.length) return usage("missing operand");
  if (base && !multiple && operands.length > 1) {
    if (operands.length > 2) {
      const { quote } = await import("safe-bash-command-fmt/quoting");
      const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
      return usage("extra operand " + quote(argv.bytes(operands[2]!)!, false, locale === "c.utf-8" || locale === "c.utf8"));
    }
    suffix = argv.bytes(operands.pop()!);
  }
  for (const i of operands) {
    const operand = argv.bytes(i)!;
    let start = 0, end = operand.length;
    while (end > 0 && operand[end - 1] === 47) end--;
    if (!end && operand.length) end = 1;
    else if (base) {
      start = end;
      while (start > 0 && operand[start - 1] !== 47) start--;
      if (suffix?.length && suffix.length < end - start && equalBytes(operand.subarray(end - suffix.length, end), suffix)) end -= suffix.length;
    } else {
      while (end > 0 && operand[end - 1] !== 47) end--;
      while (end > 1 && operand[end - 1] === 47) end--;
    }
    const length = !base && end === 0 ? 1 : end - start;
    const result = new Uint8Array(length + 1);
    if (!base && !end) result[0] = 46;
    else result.set(operand.subarray(start, end));
    result[length] = zero ? 0 : 10;
    await output(context, result);
  }
  return { exitCode: 0 };
}

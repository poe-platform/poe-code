import { getCommandArguments, type CommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { command, CommandFailure, defaultSleepScheduler, emit, type Settings } from "safe-bash-calendar-engine/time-env/shared";

const usageHint = "Try 'sleep --help' for more information.";

function quote(value: Uint8Array, utf8: boolean, checkBudget?: () => void): string {
  const escapes: Readonly<Record<number, string>> = { 7: "a", 8: "b", 9: "t", 10: "n", 11: "v", 12: "f", 13: "r" };
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let result = utf8 ? "‘" : "'";
  for (let index = 0; index < value.length;) {
    checkBudget?.();
    const byte = value[index]!;
    let length = 1;
    let character = String.fromCharCode(byte);
    if (utf8 && byte >= 0xc2 && byte <= 0xf4) {
      const size = byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4;
      try {
        character = decoder.decode(value.subarray(index, index + size));
        length = size;
      } catch { /* Malformed UTF-8 is quoted one original byte at a time. */ }
    }
    const point = character.codePointAt(0)!;
    if (point === 92 || !utf8 && point === 39 || utf8 && character === "’") result += `\\${character}`;
    else if (point < 32 || point >= 127 && (length === 1 || point <= 159)) {
      for (const byte of value.subarray(index, index + length)) result += `\\${escapes[byte] ?? byte.toString(8).padStart(3, "0")}`;
    } else result += character;
    index += length;
  }
  return result + (utf8 ? "’" : "'");
}

function duration(arguments_: CommandArguments, locale: string, utf8: boolean, checkBudget?: () => void): number {
  let decimal = ".";
  const language = locale.split(".")[0]!.split("@")[0]!.replaceAll("_", "-");
  if (language !== "C" && language !== "POSIX") {
    try {
      if (Intl.NumberFormat.supportedLocalesOf(language).length) {
        decimal = new Intl.NumberFormat(language, { numberingSystem: "latn" })
          .formatToParts(1.5).find(part => part.type === "decimal")!.value;
      }
    } catch { /* Invalid or unsupported locales retain the C decimal point. */ }
  }
  let seconds = 0;
  const invalid: number[] = [];
  for (const [index, value] of arguments_.args.entries()) {
    checkBudget?.();
    const infinity = value.replace(/^[ \t\n\r\v\f]*/, "");
    const unsuffixed = ["s", "m", "h", "d"].includes(infinity.at(-1) ?? "") ? infinity.slice(0, -1) : infinity;
    if (["inf", "+inf", "infinity", "+infinity"].includes(unsuffixed.toLowerCase())) { seconds = Infinity; continue; }
    const match = /^[ \t\n\r\v\f]*([+-]?)((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|0[xX](?:[\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+)?)([smhd]?)$/.exec(value.replace(decimal, "."));
    if (!match) { invalid.push(index); continue; }
    const hexadecimal = /^0[xX]([\da-fA-F]*)(?:\.([\da-fA-F]*))?(?:[pP]([+-]?\d+))?$/.exec(match[2]!);
    let operand: number;
    if (hexadecimal) {
      const fraction = hexadecimal[2] ?? "";
      let coefficient = BigInt(`0x${hexadecimal[1]}${fraction}`);
      if (!coefficient) continue;
      if (match[1] === "-") { invalid.push(index); continue; }
      const exponent = BigInt(hexadecimal[3] ?? "0") - 4n * BigInt(fraction.length);
      const bits = BigInt(coefficient.toString(2).length);
      // Bound expansion for arbitrarily large exponents before converting to double.
      if (bits + exponent > 1024n) { seconds = Infinity; continue; }
      if (bits + exponent < -1074n) continue;
      if (exponent >= 0n) operand = Number(coefficient << exponent);
      else {
        coefficient *= 5n ** -exponent;
        operand = Number(`${coefficient}e${exponent}`);
      }
    } else {
      // Check the coefficient before floating-point underflow can turn it into zero.
      if (match[1] === "-" && /^[^eE]*[1-9]/.test(match[2]!)) { invalid.push(index); continue; }
      operand = Number(match[2]);
    }
    const multiplier = match[3] === "d" ? 86400 : match[3] === "h" ? 3600 : match[3] === "m" ? 60 : 1;
    seconds += operand * multiplier;
  }
  if (invalid.length) throw new CommandFailure(
    invalid.map(index => `invalid time interval ${quote(arguments_.bytes(index)!, utf8, checkBudget)}`).join("\nsleep: ") + `\n${usageHint}`);
  return seconds * 1000;
}

function delay(milliseconds: number, signal: AbortSignal, configuration: Settings, checkBudget?: () => void): Promise<void> {
  signal.throwIfAborted();
  checkBudget?.();
  if (milliseconds === 0) return Promise.resolve();
  const scheduler = configuration.scheduler;
  return new Promise<void>((resolve, reject) => {
    let handle: unknown;
    let armed = false;
    let settled = false;
    let remaining = milliseconds;
    let step = 0;
    let previous: number | undefined;
    const finish = (failed: boolean, reason?: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", aborted);
      try { if (armed) { armed = false; scheduler.clearTimeout(handle); } }
      catch (error) { reject(error); return; }
      if (failed) reject(reason);
      else resolve();
    };
    const aborted = (): void => finish(true, signal.reason);
    const schedule = (): void => {
      if (settled) return;
      try {
        signal.throwIfAborted();
        checkBudget?.();
        const now = scheduler.now();
        if (!Number.isFinite(now) || Math.abs(now) > Number.MAX_SAFE_INTEGER || (previous !== undefined && now < previous)) {
          throw new RangeError("sleep scheduler must supply finite monotonic milliseconds");
        }
        if (previous !== undefined) {
          // Host timers may wake early. Injected clocks can instead be coarse
          // or frozen, so retain their scheduled-interval progress contract.
          remaining -= scheduler === defaultSleepScheduler ? now - previous : Math.max(step, now - previous);
        }
        previous = now;
        if (remaining <= 0) { finish(false); return; }
        step = Math.min(2147483647, configuration.maxTimerMilliseconds, remaining);
        const timer = scheduler.setTimeout(() => { armed = false; schedule(); }, step);
        if (settled) scheduler.clearTimeout(timer);
        else { handle = timer; armed = true; }
      } catch (error) { finish(true, error); }
    };
    signal.addEventListener("abort", aborted, { once: true });
    schedule();
  });
}

export function createSleepWithSettings(configuration: Settings): CommandDefinition {
  return command("sleep", configuration, async context => {
    if (!context.args.length) throw new CommandFailure(`missing operand\n${usageHint}`);
    const messagesLocale = context.env.LC_ALL || context.env.LC_MESSAGES || context.env.LANG || "C";
    const utf8 = messagesLocale.toLowerCase().replaceAll("-", "").includes("utf8");
    let informational: string | undefined;
    let operands = getCommandArguments(context);
    for (const [index, argument] of context.args.entries()) {
      context.checkBudget?.();
      if (argument === "--") {
        operands = operands.slice(0, index).concat(operands.slice(index + 1));
        break;
      }
      if (argument.startsWith("--")) {
        const name = argument.split("=", 1)[0]!;
        const option = ["--help", "--version"].find(value => name.length > 2 && value.startsWith(name));
        if (!option) throw new CommandFailure(`unrecognized option '${argument}'\n${usageHint}`);
        if (argument.includes("=")) throw new CommandFailure(`option '${option}' doesn't allow an argument\n${usageHint}`);
        informational = option;
        break;
      }
      if (argument.startsWith("-") && argument !== "-") throw new CommandFailure(`invalid option -- '${argument[1]}'\n${usageHint}`);
    }
    if (informational) {
      await emit(context, informational === "--help"
        ? "Usage: sleep NUMBER[SUFFIX]...\n  or:  sleep OPTION\n"
          + "Pause for NUMBER seconds, where NUMBER is an integer or floating-point.\n"
          + "SUFFIX may be 's','m','h', or 'd', for seconds, minutes, hours, days.\n"
          + "With multiple arguments, pause for the sum of their values.\n\n"
          + "      --help        display this help and exit\n"
          + "      --version     output version information and exit\n\n"
          + "GNU coreutils online help: <https://www.gnu.org/software/coreutils/>\n"
          + "Full documentation <https://www.gnu.org/software/coreutils/sleep>\n"
          + "Safe Bash waits use bounded timers and can be cancelled.\n"
        : "sleep (safe-bash, GNU coreutils compatibility) 9.7\n", configuration.limits);
      return 0;
    }
    await delay(duration(operands, context.env.LC_ALL || context.env.LC_NUMERIC || context.env.LANG || "C", utf8, context.checkBudget), context.signal, configuration, context.checkBudget);
    return 0;
  });
}

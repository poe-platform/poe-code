import type { CommandDefinition } from "safe-bash-contracts";
import { command, CommandFailure, defaultSleepScheduler, emit, type Settings } from "safe-bash-calendar-engine/time-env/shared";

function duration(arguments_: readonly string[], locale: string): number {
  if (!arguments_.length) throw new CommandFailure("missing operand");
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
  for (const value of arguments_) {
    const infinity = value.trimStart();
    const unsuffixed = ["s", "m", "h", "d"].includes(infinity.at(-1) ?? "") ? infinity.slice(0, -1) : infinity;
    if (["inf", "+inf", "infinity", "+infinity"].includes(unsuffixed.toLowerCase())) { seconds = Infinity; continue; }
    const match = /^[ \t\n\r\v\f]*([+-]?)((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|0[xX](?:[\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+)?)([smhd]?)$/.exec(value.replace(decimal, "."));
    if (!match) throw new CommandFailure(`invalid time interval: ${value}`);
    const hexadecimal = /^0[xX]([\da-fA-F]*)(?:\.([\da-fA-F]*))?(?:[pP]([+-]?\d+))?$/.exec(match[2]!);
    let operand: number;
    if (hexadecimal) {
      const fraction = hexadecimal[2] ?? "";
      let coefficient = BigInt(`0x${hexadecimal[1]}${fraction}`);
      if (!coefficient) continue;
      if (match[1] === "-") throw new CommandFailure(`invalid time interval: ${value}`);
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
      operand = Number(match[2]);
    }
    if (operand && match[1] === "-") throw new CommandFailure(`invalid time interval: ${value}`);
    const multiplier = match[3] === "d" ? 86400 : match[3] === "h" ? 3600 : match[3] === "m" ? 60 : 1;
    seconds += operand * multiplier;
  }
  return seconds * 1000;
}

function delay(milliseconds: number, signal: AbortSignal, configuration: Settings): Promise<void> {
  signal.throwIfAborted();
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
    let informational: string | undefined;
    let operands = context.args;
    for (const [index, argument] of context.args.entries()) {
      if (argument === "--") {
        operands = [...context.args.slice(0, index), ...context.args.slice(index + 1)];
        break;
      }
      if (argument === "--help" || argument === "--version") { informational = argument; break; }
      if (argument.startsWith("-") && argument !== "-") throw new CommandFailure(`invalid option: ${argument}`);
    }
    if (informational) {
      await emit(context, informational === "--help"
        ? "Usage: sleep NUMBER[smhd] ...\nSum nonnegative decimal or hexadecimal durations (inf waits indefinitely); cancellation clears pending timers.\n"
        : "sleep (safe-bash virtual command)\n", configuration.limits);
      return 0;
    }
    await delay(duration(operands, context.env.LC_ALL || context.env.LC_NUMERIC || context.env.LANG || "C"), context.signal, configuration);
    return 0;
  });
}

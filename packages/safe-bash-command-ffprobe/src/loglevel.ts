const levels = new Map([
  ["quiet", -8], ["panic", 0], ["fatal", 8], ["error", 16], ["warning", 24],
  ["info", 32], ["verbose", 40], ["debug", 48], ["trace", 56],
]);

export function parseProbeLogOptions(args: readonly string[]) {
  let level = 32, showLevel = false, explicit = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "-v" && args[i] !== "-loglevel") continue;
    explicit = true;
    const original = args[++i];
    if (original === undefined) throw new Error(`Missing value for ${args[i - 1]}`);
    let value = original, firstFlag = true;
    while (value) {
      const sign = value[0];
      const start = sign === "+" || sign === "-" ? 1 : 0;
      const flag = ["repeat", "level"].find(flag => value.startsWith(flag, start)
        && [undefined, "+", "-"].includes(value[start + flag.length]));
      if (!flag) break;
      if (firstFlag && start === 0) showLevel = false;
      if (flag === "level") showLevel = sign !== "-";
      firstFlag = false;
      value = value.slice(start + flag.length);
    }
    if (!value && !firstFlag) continue;
    if (value.startsWith("+")) value = value.slice(1);
    const named = levels.get(value);
    const digits = value.startsWith("-") ? value.slice(1) : value;
    const numeric = digits.length > 0 && [...digits].every(char => char >= "0" && char <= "9");
    const next = named ?? (numeric ? Number(value) : NaN);
    if (!Number.isInteger(next) || next < -2147483648 || next > 2147483647)
      throw new Error(`Invalid log level "${original}"`);
    level = next;
  }
  return { level, showLevel, explicit };
}

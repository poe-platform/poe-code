export function parseLogLevel(input: string | undefined, level: number, severity: boolean) {
  if (input === undefined) throw new Error("Missing value for loglevel");
  let value = input;
  // Flags may be set without replacing the current severity threshold.
  let firstFlag = true;
  while (value) {
    const sign = value[0];
    const start = sign === "+" || sign === "-" ? 1 : 0;
    const flag = ["repeat", "level", "time", "datetime"].find(flag =>
      value.startsWith(flag, start) && [undefined, "+", "-"].includes(value[start + flag.length]));
    if (!flag) break;
    if (firstFlag && start === 0) severity = false;
    if (flag === "level") severity = sign !== "-";
    firstFlag = false;
    value = value.slice(start + flag.length);
  }
  if (!value) return { level, severity };
  if (value.startsWith("+")) value = value.slice(1);
  const levels: Record<string, number> = { quiet: -8, panic: 0, fatal: 8, error: 16, warning: 24, info: 32, verbose: 40, debug: 48, trace: 56 };
  if (Object.hasOwn(levels, value)) return { level: levels[value]!, severity };

  // strtol(..., 10) accepts leading whitespace and a sign, but no suffix,
  // fractional part, exponent or alternate radix.
  let digits = value.trimStart();
  if (digits.startsWith("+") || digits.startsWith("-")) digits = digits.slice(1);
  if ((value !== "" && !digits) || Array.from(digits).some(character => character < "0" || character > "9") ||
      !Number.isFinite(Number(value))) {
    throw new Error(`Invalid loglevel "${value}". Possible levels are numbers or: ${Object.keys(levels).join(", ")}`);
  }
  return { level: Number(value), severity };
}

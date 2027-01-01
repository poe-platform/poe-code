import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export class UsageError extends PublicDiagnostic {}

export interface Format {
  readonly unit: bigint;
  readonly suffix: string;
  readonly human?: 1000 | 1024;
  readonly grouping?: boolean;
}

export function blockSize(value: string, allowZero = false): Format {
  const grouping = value.startsWith("'");
  if (grouping) value = value.slice(1);
  if (value && "human-readable".startsWith(value)) return { unit: 1n, suffix: "", human: 1024, grouping };
  if (value && "si".startsWith(value)) return { unit: 1n, suffix: "", human: 1000, grouping };
  const match = /^(?:[ \t\n\r\v\f]*\+?(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*))?([kKmMGTPEZYRQ]?)(iB|B)?$/u.exec(value);
  if (!match || (!match[1] && !match[2]) || (match[3] && !match[2])) throw new UsageError(`invalid block size '${value}'`);
  const number = match[1] ?? "1";
  const hex = number.startsWith("0x") || number.startsWith("0X");
  const octal = !hex && number.startsWith("0");
  const digits = number.slice(hex ? 2 : octal ? 1 : 0).replace(/^0+/u, "");
  if (digits.length > (hex ? 16 : octal ? 22 : 20)) throw new UsageError(`block size exceeds unsigned 64-bit range '${value}'`);
  const multiplier = BigInt((hex ? "0x" : octal ? "0o" : "") + (digits || "0"));
  const power = match[2] ? "KMGTPEZYRQ".indexOf(match[2].toUpperCase()) + 1 : 0;
  const unit = multiplier * BigInt(match[3] === "B" ? 1000 : 1024) ** BigInt(power);
  if (unit < (allowZero ? 0n : 1n) || unit > 0xffffffffffffffffn) throw new UsageError(`invalid or overflowing block size '${value}'`);
  let suffix = "";
  if (!match[1]) {
    suffix = match[2]!.toUpperCase();
    if (match[3] === "B") suffix = `${suffix === "K" ? "k" : suffix}B`;
    else if (match[3] === "iB") suffix += "iB";
  }
  return { unit, suffix, grouping };
}

export function thresholdSize(value: string): bigint {
  const match = /^([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)?([kKmMGTPEZYRQ]?(?:iB|B)?)$/u.exec(value);
  if (!match || (!match[2] && !match[3])) throw new UsageError(`invalid --threshold argument '${value}'`);
  const number = match[2] ?? "1";
  const hex = number.startsWith("0x") || number.startsWith("0X");
  const octal = !hex && number.startsWith("0");
  const digits = number.slice(hex ? 2 : octal ? 1 : 0).replace(/^0+/u, "");
  // Bound conversion independently of argument limits, including the sync path.
  if (digits.length > (hex ? 16 : octal ? 22 : 20)) throw new UsageError(`invalid --threshold argument '${value}'`);
  const magnitude = BigInt((hex ? "0x" : octal ? "0o" : "") + (digits || "0"));
  const unit = blockSize(`${magnitude}${match[3]}`, true).unit;
  if (match[1] === "-" && unit === 0n) throw new UsageError(`invalid --threshold argument '${value}'`);
  return match[1] === "-" ? -unit : unit;
}

function ceiling(value: bigint, divisor: bigint): bigint {
  return (value + divisor - 1n) / divisor;
}

export function numericFormat(env: Readonly<Record<string, string | undefined>>, grouping = false): Intl.NumberFormat | undefined {
  const selected = env.LC_ALL || env.LC_NUMERIC || env.LANG || "C";
  const language = selected.split(".")[0]!.split("@")[0]!.split("_").join("-");
  if (language === "C" || language === "POSIX") return undefined;
  try {
    if (!Intl.NumberFormat.supportedLocalesOf(language).length) return undefined;
    return new Intl.NumberFormat(language, { useGrouping: grouping, numberingSystem: "latn", maximumFractionDigits: 1 });
  } catch { return undefined; }
}

export function formatSize(bytes: bigint, format: Format, numeric?: Intl.NumberFormat): string {
  if (!format.human) {
    const count = ceiling(bytes, format.unit);
    return `${numeric ? numeric.format(count) : count}${format.suffix}`;
  }
  const base = BigInt(format.human);
  let unit = 1n;
  let exponent = 0;
  while (bytes >= unit * base) { unit *= base; exponent++; }
  if (exponent === 0) return numeric ? numeric.format(bytes) : String(bytes);
  if (ceiling(bytes, unit) >= base) { unit *= base; exponent++; }
  const tenths = ceiling(bytes * 10n, unit);
  const number = tenths < 100n
    ? `${numeric ? numeric.format(tenths / 10n) : tenths / 10n}${numeric?.formatToParts(1.1).find(part => part.type === "decimal")?.value ?? "."}${tenths % 10n}`
    : numeric ? numeric.format(ceiling(bytes, unit)) : String(ceiling(bytes, unit));
  const suffix = (format.human === 1000 ? "kMGTPEZYRQ" : "KMGTPEZYRQ")[exponent - 1]!;
  return number + suffix;
}

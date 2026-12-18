import { FsError } from "safe-bash-contracts";
import { UsageError } from "safe-bash-io-engine/internal";

export interface SizeFormat {
  readonly block: bigint;
  readonly base: bigint;
  readonly suffix: string;
}

export function parseBlockSize(value: string, check?: () => void): SizeFormat {
  if (value === "human-readable" || value === "si") return { block: 1n, base: value === "si" ? 1000n : 1024n, suffix: "" };
  let end = 0;
  while (end < value.length && value[end]! >= "0" && value[end]! <= "9") { check?.(); end++; }
  const suffix = value.slice(end);
  let scale = 1n;
  let label = "";
  if (suffix) {
    const unit = "KMGTPEZYRQ".indexOf(suffix[0]!.toUpperCase());
    const tail = suffix.slice(1);
    if (unit < 0 || tail !== "" && tail !== "B" && tail !== "iB") throw new UsageError(`invalid --block-size argument '${value}'`);
    scale = (tail === "B" ? 1000n : 1024n) ** BigInt(unit + 1);
    label = (unit === 0 && tail === "B" ? "k" : suffix[0]!.toUpperCase()) + tail;
  }
  const block = (end ? BigInt(value.slice(0, end)) : 1n) * scale;
  if (!value || block === 0n) throw new UsageError(`invalid --block-size argument '${value}'`);
  return { block, base: 0n, suffix: end ? "" : label };
}

export function formatSize(size: bigint | undefined, format: SizeFormat): string {
  if (size === undefined) return "?";
  if (size < 0n) throw new FsError("EINVAL", { message: "file size must be a nonnegative integer" });
  if (!format.base) return String((size + format.block - 1n) / format.block) + format.suffix;
  if (size < format.base) return String(size);
  const units = format.base === 1000n ? "kMGTPEZYRQ" : "KMGTPEZYRQ";
  let unit = 0, scale = format.base;
  while (unit < units.length - 1 && size > (format.base - 1n) * scale) { scale *= format.base; unit++; }
  const tenths = (size * 10n + scale - 1n) / scale;
  return (tenths < 100n ? `${tenths / 10n}.${tenths % 10n}` : String((size + scale - 1n) / scale)) + units[unit]!;
}

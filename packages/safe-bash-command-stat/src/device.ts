import { FsError, type FuseStat } from "safe-bash-contracts";

// GNU/Linux dev_t stores 32-bit major and minor numbers in a 64-bit value.
export function deviceField(stat: FuseStat, code: string): bigint | undefined {
  if (code === "Hd" || code === "Ld") {
    const dev = stat.dev;
    if (dev === undefined) return undefined;
    if (dev < 0n || dev > 0xffffffffffffffffn) throw new FsError("EIO", { message: "invalid device number" });
    return code === "Hd" ? ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n)
      : (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
  }
  const major = stat.rdevMajor ?? (stat.type === "character" ? undefined : 0n);
  const minor = stat.rdevMinor ?? (stat.type === "character" ? undefined : 0n);
  for (const value of [major, minor]) {
    if (value !== undefined && (value < 0n || value > 0xffffffffn)) throw new FsError("EIO", { message: "invalid device component" });
  }
  if (code === "Hr") return major;
  if (code === "Lr") return minor;
  if (major === undefined || minor === undefined) return undefined;
  return ((major & 0xfffn) << 8n) | ((major & 0xfffff000n) << 32n)
    | (minor & 0xffn) | ((minor & 0xffffff00n) << 12n);
}


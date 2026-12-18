import type { FuseStat } from "safe-bash-contracts";

export function symbolicMode(stat: FuseStat): string {
  const mode = stat.mode ?? 0;
  let text = (mode & 0o170000) === 0o060000 ? "b"
    : ({ file: "-", directory: "d", symlink: "l", character: "c", fifo: "p", socket: "s" })[stat.type];
  for (let group = 0; group < 3; group++) {
    const shift = 6 - group * 3;
    text += mode & (4 << shift) ? "r" : "-";
    text += mode & (2 << shift) ? "w" : "-";
    const executable = mode & (1 << shift);
    text += mode & (0o4000 >> group)
      ? group === 2 ? executable ? "t" : "T" : executable ? "s" : "S"
      : executable ? "x" : "-";
  }
  return text;
}

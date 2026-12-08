import type { FileStat } from "@poe-code/safe-fs/runtime-core";

export const legacyStat: FileStat = {
  type: "file",
  size: 0,
  mode: 0o644,
  mtimeMs: 0,
  atimeMs: 0,
  ctimeMs: 0,
};

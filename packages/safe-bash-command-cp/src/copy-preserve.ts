import { statFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext, type FuseStat } from "safe-bash-contracts";
import type { copyOptions } from "./copy-options.js";
import { admitFilesystemModes } from "safe-bash-io-engine/commands/filesystem-requirements";

export type CopyAttribute = "mode" | "ownership" | "timestamps" | "links";

export type CopyOptions = ReturnType<typeof copyOptions> & {
  readonly maxRecursiveDirectoryDepth?: number;
  readonly umask: number;
  readonly memory: { metadata: (() => void)[]; identities: (() => void)[] };
  readonly confirmOverwrite?: (operand: string) => Promise<boolean>;
};

export async function admitCopyPreservation(
  context: CommandContext, preserve: ReadonlySet<CopyAttribute>, source: FuseStat, target: string, destination: FuseStat, existing?: FuseStat,
): Promise<void> {
  const modes: string[] = [];
  if (preserve.has("mode") && source.type !== "symlink") {
    modes.push("mode");
    if (source.mode === undefined || destination.permissions !== true || !context.fs.setattr) throw new FsError("ENOTSUP", { syscall: "chmod", path: target });
  }
  if (preserve.has("timestamps")) {
    modes.push("timestamps");
    if (!context.fs.setattr) throw new FsError("ENOTSUP", { syscall: "utimes", path: target });
  }
  if (preserve.has("ownership")) {
    if (source.uid === undefined || source.gid === undefined
      || existing && (existing.uid !== source.uid || existing.gid !== source.gid)) {
      throw new FsError("ENOTSUP", { syscall: "cp", path: target, message: "preserving ownership requires matching reported owners; ownership changes are unavailable" });
    }
  }
  if (modes.length) await admitFilesystemModes(context, "cp", modes);
}

export async function preserveCopyMetadata(
  context: CommandContext, preserve: ReadonlySet<CopyAttribute>, source: FuseStat, target: string,
): Promise<void> {
  if (preserve.has("ownership")) {
    const copied = await statFusePath(context.fs, target, { followFinal: false, signal: context.signal });
    // Content copies follow their destination; preserved links do not.
    const owner = source.type !== "symlink" && copied.type === "symlink"
      ? await statFusePath(context.fs, target, { signal: context.signal }) : copied;
    if (owner.uid !== source.uid || owner.gid !== source.gid) {
      throw new FsError("ENOTSUP", { syscall: "cp", path: target, message: "ownership changes are unavailable" });
    }
  }
  if (preserve.has("mode") && source.type !== "symlink") {
    if (source.mode === undefined) throw new FsError("ENOTSUP", { syscall: "chmod", path: target });
    await setattrFusePath(context.fs, target, { mode: source.mode & 0o7777 }, { signal: context.signal });
  }
  if (preserve.has("timestamps")) {
    if (source.atimeNs === undefined || source.mtimeNs === undefined) throw new FsError("ENOTSUP", { syscall: "utimes", path: target });
    await setattrFusePath(context.fs, target, { atimeNs: source.atimeNs, mtimeNs: source.mtimeNs }, { followFinal: source.type !== "symlink", signal: context.signal });
  }
}

import { statFusePath, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { dirname, FsError, type CommandContext } from "safe-bash-contracts";
import { codeOf } from "safe-bash-io-engine/internal";

/** Resolve final symlinks while allowing their target to be created exclusively. */
export async function touchTarget(context: CommandContext, path: string): Promise<string> {
  for (let links = 0; ; links++) {
    context.signal.throwIfAborted();
    let stat;
    try { stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }); }
    catch (error) {
      context.signal.throwIfAborted();
      if (codeOf(error) === "ENOENT") return path;
      throw error;
    }
    if (stat.type !== "symlink") return path;
    if (links === 40) throw new FsError("ELOOP", { syscall: "touch", path });
    const target = await readlinkFusePath(context.fs, path, { signal: context.signal });
    path = target.startsWith("/") ? target : `${dirname(path)}/${target}`;
  }
}

import { resolveFuseParent, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import type { FuseEntry } from "@poe-code/safe-fs/contracts";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";

/** Commit the repaired file and its original-byte backup together. */
export async function replaceWarnedInput(context: CommandContext, path: string, source: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void> {
  const fs = scopeFuseFileSystem(context.fs, () => {}, signal);
  context.registerCleanup?.(() => fs.destroy());
  let failed = false;
  try {
    if (!fs.publish) throw new FsError("ENOTSUP", { path, syscall: "publish" });
    const parent = await resolveFuseParent(fs, path, { signal });
    const original = await fs.lookup(parent.ino, parent.name, { signal });
    if (original.attr.type !== "file") throw new FsError("EINVAL", { path, syscall: "publish" });
    if (original.attr.revision === undefined) throw new FsError("ENOTSUP", { path, syscall: "publish" });
    const suffix = new TextEncoder().encode(".~qpdf-orig");
    const backupName = new Uint8Array(parent.name.length + suffix.length);
    backupName.set(parent.name); backupName.set(suffix, parent.name.length);
    let backup: FuseEntry | undefined;
    try { backup = await fs.lookup(parent.ino, backupName, { signal }); }
    catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
    if (backup && backup.attr.type !== "file") throw new FsError("EINVAL", { path: path + ".~qpdf-orig", syscall: "publish" });
    if (backup && backup.attr.revision === undefined) throw new FsError("ENOTSUP", { path: path + ".~qpdf-orig", syscall: "publish" });
    const chunks = (async function* () {
      for await (const bytes of source) {
        await writeFileOutput({ ...(context.registerCleanup ? { registerCleanup: context.registerCleanup } : {}), signal }, bytes, async () => {});
        yield bytes;
      }
    })();
    await fs.publish(parent.ino, parent.name, chunks, {
      expected: original.attr.revision, ancestors: parent.ancestors,
      mode: (original.attr.mode ?? 0o666) & 0o7777, signal,
      backup: { parent: parent.ino, name: backupName, expected: backup?.attr.revision ?? null, ancestors: parent.ancestors }
    });
  } catch (error) { failed = true; throw error; }
  finally { await fs.destroy().catch(error => { if (!failed) throw error; }); }
}

import { FsError } from "safe-bash-contracts";
import { resolveFusePath, scopeFuseFileSystem, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Anonymous caller-owned storage remains pinned throughout every replay. */
export async function createReplay(core: FuseFileSystem, directory: string, signal: AbortSignal) {
 const fs = scopeFuseFileSystem(core, () => {}, signal);
 let stage;
 let sealed: FuseStat;
 try {
  if (!fs.createAnonymous || !fs.write) throw new FsError("ENOTSUP", { message: "Upload replay requires anonymous caller storage" });
  const parent = await resolveFusePath(fs, directory, { signal });
  stage = await fs.createAnonymous(parent.ino, 0o600, { signal });
  sealed = await fs.getattr(stage.ino, stage.fh, { signal });
  signal.throwIfAborted();
 } catch (error) { await fs.destroy().catch(() => {}); throw error; }
 const { ino, fh } = stage;
 const verify = async (replaySignal: AbortSignal): Promise<void> => {
  let actual: FuseStat;
  try { actual = await fs.getattr(ino, fh, sealed.revision === undefined ? { signal: replaySignal } : { signal: replaySignal, expected: sealed.revision }); }
  catch (error) {
   signal.throwIfAborted();
   replaySignal.throwIfAborted();
   if (sealed.revision !== undefined && error instanceof FsError && error.code === "EAGAIN") throw new FsError("EBUSY", { message: "Upload replay storage changed" });
   throw error;
  }
  if (actual.type !== "file" || (actual.revision === undefined) !== (sealed.revision === undefined) || actual.size !== sealed.size || actual.mtimeNs !== sealed.mtimeNs
   || actual.ctimeNs !== sealed.ctimeNs) throw new FsError("EBUSY", { message: "Upload replay storage changed" });
 };
 let size = 0n;
 let replayStarted = false;
 let closing: Promise<void> | undefined;
 return {
  async write(bytes: Uint8Array) {
   if (closing || replayStarted) throw new FsError("EBADF");
   for (let offset = 0; offset < bytes.length;) {
    const chunk = bytes.subarray(offset, offset + 16384);
    const count = await fs.write!(ino, fh, size, chunk, { signal });
    if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new FsError("EIO", { message: "Invalid upload replay write" });
    size += BigInt(count); offset += count;
    sealed = await fs.getattr(ino, fh, { signal });
   }
  },
  async *read(replaySignal: AbortSignal) {
   if (closing) throw new FsError("EBADF");
   replaySignal.throwIfAborted();
   replayStarted = true;
   if (sealed.size !== size) throw new FsError("EIO", { message: "Incomplete upload replay storage" });
   let chunks = 0;
   for (let position = 0n; position < size;) {
    if (++chunks % 256 === 0) await yieldTurn(replaySignal);
    replaySignal.throwIfAborted();
    await verify(replaySignal);
    const count = Number(size - position > 16384n ? 16384n : size - position);
    const bytes = await fs.read(ino, fh, position, count, { signal: replaySignal });
    if (!bytes.length || bytes.length > count) throw new FsError("EIO", { message: "Invalid upload replay read" });
    await verify(replaySignal);
    position += BigInt(bytes.length);
    yield bytes.slice();
   }
  },
  close(): Promise<void> { return closing ??= fs.destroy(); },
 };
}

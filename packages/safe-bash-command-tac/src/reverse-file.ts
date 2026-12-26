import { FsError, type ByteSource } from "safe-bash-contracts";
import { resolveFusePath, type FuseFileHandle } from "safe-bash-contracts/filesystem";
import { diagnostic, pathOf } from "safe-bash-io-engine/internal";
import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

class InputFailure extends Error {
  constructor(readonly original: unknown) { super("input failed"); }
}

// Only snapshots admit reverse reads: seekable ordinary handles can change
// between windows, including their size and the inode behind the pathname.
export async function reverseFile(session: Session, name: string, consume: (blocks: ByteSource, size: bigint) => Promise<void>, charge: (count: number) => void): Promise<boolean> {
  const { fs } = session.context;
  if (!fs.openSnapshot || !fs.fileInfo) return false;
  let entry: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
  let handle: FuseFileHandle | undefined;
  let closing: Promise<void> | undefined;
  let accepting = true;
  const check = () => {
    session.signal.throwIfAborted();
    session.context.stdout.ownedOutput?.consumerClosed.throwIfAborted();
    if (!accepting) throw new FsError("EBADF");
  };
  const input = async <T>(operation: () => Promise<T>): Promise<T> => {
    check();
    try { return await operation(); }
    catch (error) { check(); throw new InputFailure(error); }
  };
  const close = (): Promise<void> => {
    accepting = false;
    return closing ??= Promise.resolve().then(async () => {
      await work.catch(() => {});
      try { if (handle !== undefined) await fs.release(entry!.ino, handle); }
      finally { await entry?.forget(); }
    });
  };
  session.context.registerCleanup?.(close);
  const work = Promise.resolve().then(async () => {
    entry = await input(async () => {
      if (!name) throw new FsError("ENOENT", { path: name });
      return resolveFusePath(fs, pathOf(session.context, name), { signal: session.signal });
    });
    check();
    if (entry.attr.type !== "file") return false;
    try { handle = await input(() => fs.openSnapshot!(entry!.ino, { signal: session.signal })); }
    catch (error) {
      if (error instanceof InputFailure && error.original instanceof FsError && error.original.code === "ENOTSUP") return false;
      throw error;
    }
    check();
    let info;
    try { info = await input(() => fs.fileInfo!(entry!.ino, handle!, { signal: session.signal })); }
    catch (error) {
      if (!(error instanceof InputFailure) || !(error.original instanceof FsError) || error.original.code !== "ENOTSUP") throw error;
    }
    check();
    if (info?.seekable !== true) return false;
    const attr = await input(() => fs.getattr(entry!.ino, handle!, { signal: session.signal }));
    check();
    if (attr.type !== "file" || attr.size < 0n) return false;
    const blocks = async function* (): ByteSource {
      let position = attr.size;
      while (position > 0n) {
        await session.step();
        await session.buffered.flush();
        const length = Number(position < 65536n ? position : 65536n);
        position -= BigInt(length);
        const block = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
          await session.step();
          const chunk = await input(async () => {
            const bytes = await fs.read(entry!.ino, handle!, position + BigInt(filled), Math.min(length - filled, session.limits.maxChunkBytes), { signal: session.signal });
            if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > Math.min(length - filled, session.limits.maxChunkBytes)) throw new FsError("EIO");
            return bytes;
          });
          check();
          charge(chunk.length);
          // Copy borrowed provider storage before the next positioned read.
          block.set(chunk, filled);
          filled += chunk.length;
        }
        yield block;
      }
    };
    await consume(blocks(), attr.size);
    return true;
  });
  let failure: { reason: unknown } | undefined;
  let handled = false;
  try { handled = await work; }
  catch (reason) { failure = { reason }; }
  try { await close(); }
  catch (reason) { failure ??= { reason }; }
  if (failure) {
    session.signal.throwIfAborted();
    if (!(failure.reason instanceof InputFailure)) throw failure.reason;
    await diagnostic(session.context, failure.reason.original);
    session.failed = true;
    return true;
  }
  return handled;
}

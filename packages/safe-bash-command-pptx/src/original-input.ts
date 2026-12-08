import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import type { PptxRetainedInput } from "./streaming-inputs.js";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs/core";

/** Compare incrementally; metadata checks and conditional publication remain
 * the caller's responsibility. */
export async function verifyOriginalInput(
  fs: FuseFileSystem,
  path: string,
  original: Uint8Array | Pick<PptxRetainedInput, "size" | "read">,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted();
  signal.throwIfAborted();
  const length = original instanceof Uint8Array ? original.length : original.size;
  if (!Number.isSafeInteger(length) || length < 0) throw new FsError("EINVAL");
  let offset = 0;
  const compare = async (chunk: Uint8Array): Promise<void> => {
    signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) throw new FsError("EIO");
    if (chunk.length > length - offset) throw new FsError("EAGAIN");
    if (original instanceof Uint8Array) {
      for (let index = 0; index < chunk.length; index++) {
        if (chunk[index] !== original[offset + index]) throw new FsError("EAGAIN");
      }
    } else {
      const owned = new Uint8Array(chunk);
      for (let index = 0; index < owned.length;) {
        const expected = await original.read(offset + index, Math.min(16384, owned.length - index), { signal });
        signal.throwIfAborted();
        if (!(expected instanceof Uint8Array) || !expected.length || expected.length > Math.min(16384, owned.length - index)) throw new FsError("EIO");
        for (let n = 0; n < expected.length; n++) if (owned[index + n] !== expected[n]) throw new FsError("EAGAIN");
        index += expected.length;
      }
    }
    offset += chunk.length;
  };
  for await (const chunk of readFuseFileStream(fs, path, { signal, chunkSize: 65536 })) await compare(chunk);
  if (offset !== length) throw new FsError("EAGAIN");
}

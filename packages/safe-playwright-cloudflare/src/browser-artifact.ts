import { mkdirFusePath, removeFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import type { PlaywrightArtifactCapture } from "@poe-platform/safe-bash/playwright";

/** Cloudflare's tracing client writes to its private /tmp filesystem. Read a
 * bounded artifact only after the producer settles, and always retire its files. */
export async function captureBrowserArtifact(
  produce: Parameters<PlaywrightArtifactCapture>[0],
  options: Parameters<PlaywrightArtifactCapture>[1],
  fs: FuseFileSystem | undefined
): Promise<Uint8Array> {
  const { signal, maxBytes, extension } = options;
  signal.throwIfAborted();
  if (
    (maxBytes !== Infinity && !Number.isSafeInteger(maxBytes)) ||
    maxBytes < 1 ||
    !extension ||
    extension.length > 16 ||
    [...extension].some((letter) => !"abcdefghijklmnopqrstuvwxyz0123456789".includes(letter))
  )
    throw new Error("Invalid browser artifact options");
  if (!fs) throw new Error("Browser artifact filesystem unavailable");
  const directory = `/tmp/poe-browser-artifact-${crypto.randomUUID()}`;
  await mkdirFusePath(fs, directory, { signal, mode: 0o700 });
  let failed = false;
  try {
    signal.throwIfAborted();
    const path = `${directory}/artifact.${extension}`;
    await produce(path);
    signal.throwIfAborted();
    const file = await resolveFusePath(fs, path, { followFinal: false, signal });
    try {
      if (file.attr.type !== "file") throw new Error("Browser artifact must be a regular file");
      const fh = await fs.open(file.ino, { signal });
      try {
        const stat = await fs.getattr(file.ino, fh, { signal });
        if (stat.type !== "file" || (maxBytes !== Infinity && stat.size > BigInt(maxBytes)))
          throw new Error("Browser artifact byte limit exceeded");
        if (stat.size < 0n || stat.size >= BigInt(Number.MAX_SAFE_INTEGER))
          throw new Error("Invalid browser artifact size");
        const bytes = new Uint8Array(Number(stat.size) + 1);
        let offset = 0;
        while (offset < bytes.byteLength) {
          const chunk = await fs.read(
            file.ino,
            fh,
            BigInt(offset),
            Math.min(65536, bytes.byteLength - offset),
            {
              signal
            }
          );
          if (!chunk.byteLength) break;
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        if (BigInt(offset) !== stat.size)
          throw new Error("Browser artifact changed during capture");
        signal.throwIfAborted();
        return bytes.slice(0, offset);
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        await fs.release(file.ino, fh).catch((error) => {
          if (!failed) throw error;
        });
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await file.forget().catch((error) => {
        if (!failed) throw error;
      });
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await removeFusePath(fs, directory, { recursive: true, force: true }).catch((error) => {
      if (!failed) throw error;
    });
  }
}

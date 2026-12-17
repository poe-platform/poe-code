import { FsError, type ByteSource } from "safe-bash-contracts";
import { openFuseFile } from "safe-bash-contracts/filesystem";
import { diagnostic, pathOf } from "safe-bash-io-engine/internal";
import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { objectRegions } from "./object.js";

class InputFailure extends Error {
  constructor(readonly original: unknown) { super("input failed"); }
}

export async function dataFiles(session: Session, names: readonly string[], target: string | undefined,
  process: (source: ByteSource, name: string, offset: number) => Promise<void>): Promise<void> {
  const { fs } = session.context, { signal } = session;
  let inputBytes = 0;
  let data = true;
  const input = async <T>(operation: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    try { return await operation(); }
    catch (error) { signal.throwIfAborted(); throw new InputFailure(error); }
  };
  for (const name of names) {
    if (name === "-") { data = false; continue; }
    try {
      const file = await input(async () => {
        if (!name) throw new FsError("ENOENT", { path: name });
        return openFuseFile(fs, pathOf(session.context, name), { flag: "r", signal });
      });
      let failed = false;
      try {
        const initial = await input(() => fs.getattr(file.ino, file.fh, { signal }));
        const info = await input(async () => {
          try { return await fs.fileInfo?.(file.ino, file.fh, { signal }); }
          catch (error) { if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error; }
        });
        const seekable = initial.type === "file" && info?.seekable === true && initial.revision !== undefined
          && initial.size >= 0n && initial.size <= BigInt(Number.MAX_SAFE_INTEGER);
        const verify = async () => {
          if (!seekable) return;
          await input(async () => {
            const current = await fs.getattr(file.ino, file.fh, { signal, expected: initial.revision! });
            if (current.type !== initial.type || current.size !== initial.size || current.revision === undefined
              || current.mtimeNs !== initial.mtimeNs || current.ctimeNs !== initial.ctimeNs) throw new FsError("EAGAIN", { path: name });
          });
        };
        const read = async (offset: number, length: number) => {
          await session.step();
          await session.buffered.flush();
          await verify();
          const maximum = Math.min(length, 65536, session.limits.maxChunkBytes, session.limits.maxInputBytes - inputBytes + 1);
          const bytes = await input(async () => {
            const bytes = await fs.read(file.ino, file.fh, BigInt(offset), maximum, { signal });
            if (!(bytes instanceof Uint8Array) || bytes.length > maximum) throw new FsError("EIO", { path: name });
            return new Uint8Array(bytes);
          });
          await verify();
          inputBytes += bytes.length;
          session.check(inputBytes, session.limits.maxInputBytes, "input");
          await session.step(bytes.length);
          return bytes;
        };
        if (!data) {
          await process((async function* () {
            for (let offset = 0;;) {
              const bytes = await read(offset, 65536);
              if (!bytes.length) break;
              offset += bytes.length;
              yield bytes;
            }
          })(), name, 0);
          continue;
        }
        let size: number, range: (offset: number, length: number) => ByteSource;
        if (seekable) {
          size = Number(initial.size);
          range = (offset, length) => (async function* () {
            for (let position = offset; position < offset + length;) {
              const bytes = await read(position, offset + length - position);
              if (!bytes.length) throw new InputFailure(new FsError("EIO", { path: name, message: "Unexpected end of strings input" }));
              position += bytes.length;
              yield bytes;
            }
          })();
        } else {
          // Sequential handles cannot revisit headers or out-of-order sections.
          const chunks: Uint8Array[] = [];
          size = 0;
          for (;;) {
            const bytes = await read(size, 65536);
            if (!bytes.length) break;
            chunks.push(bytes); size += bytes.length;
          }
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          chunks.length = 0;
          range = (offset, length) => (async function* () {
            const width = Math.min(65536, session.limits.maxChunkBytes);
            for (let at = offset; at < offset + length; at += width) {
              await session.step();
              yield bytes.subarray(at, Math.min(at + width, offset + length));
            }
          })();
        }
        const regions = await objectRegions(size, async (offset, length) => {
          const bytes = new Uint8Array(length);
          let position = 0;
          for await (const chunk of range(offset, length)) { bytes.set(chunk, position); position += chunk.length; }
          return bytes;
        }, session, target);
        for (const region of regions) await process(range(region.offset, region.length), name, region.offset);
        await verify();
      } catch (error) { failed = true; throw error; }
      finally {
        await file.release().catch(error => { if (!failed) throw new InputFailure(error); });
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof InputFailure)) throw error;
      await diagnostic(session.context, error.original);
      session.failed = true;
    }
  }
}

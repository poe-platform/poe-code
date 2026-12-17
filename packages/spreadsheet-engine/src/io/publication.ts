import type { BytePath } from "@poe-code/safe-fs/contracts";
import { FsError, resolveFusePath, resolveFusePublicationTarget, scopeFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { SsconvertError, type ByteSource, type CapabilityContext, type FileOutput } from "../contracts.js";
import { ioFailure, FileWriteError } from "../io-errors.js";
import { resourceUri } from "../resource-uri.js";

export type PublicationFileSystem = FuseFileSystem;

/** Retain an anonymous output until conditional publication succeeds. */
export function createVfsOutput(filesystem: FuseFileSystem,
  writeBytes: (bytes: Uint8Array, write: (bytes: Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void> = (bytes, write) => write(bytes)) {
  return async (filename: string | BytePath, context: CapabilityContext): Promise<FileOutput> => {
    const { signal } = context;
    const cwd = context.environment.cwd ?? context.environment.env.PWD ?? "/";
    const uri = resourceUri(typeof filename === "string" ? filename : filename.bytes(), cwd);
    let links = 0;
    const fs = scopeFuseFileSystem(new Proxy(Object.create(filesystem) as FuseFileSystem, {
      get(_target, key) {
        if (key === "readlink") return async (...args: Parameters<FuseFileSystem["readlink"]>) => {
          if (++links > (context.limits.outputSymlinks ?? Infinity))
            throw new SsconvertError("resource-limit", "ssconvert output symlink limit exceeded");
          return filesystem.readlink(...args);
        };
        const value = Reflect.get(filesystem, key, filesystem);
        return typeof value === "function" ? value.bind(filesystem) : value;
      }
    }), () => {}, signal);
    let closed = false;
    let writes: Promise<void> = Promise.resolve();
    let failure: { error: unknown } | undefined;
    const check = () => {
      signal.throwIfAborted();
      if (closed) throw new SsconvertError("invalid-request", "ssconvert file output is closed");
      if (failure) throw failure.error;
    };
    let acquired!: () => void;
    const acquiring = new Promise<void>(resolve => { acquired = resolve; });
    let cleanup: Promise<void> | undefined;
    const abort = () => {
      closed = true;
      return cleanup ??= (async () => {
        await acquiring;
        await writes.catch(() => {});
        await fs.destroy();
      })();
    };
    context.own(abort);
    try {
      check();
      if (!fs.publish || !fs.createAnonymous || !fs.write) throw new SsconvertError("capability-denied", "Filesystem anonymous storage and atomic publication are required");
      const target = await resolveFusePublicationTarget(fs, filename, { signal, maxSymlinks: Infinity });
      check();
      const existing = target.entry;
      if (existing && existing.attr.type !== "file") throw new FileWriteError(uri, `${filename}: Is not a regular file`);
      if (existing) {
        if (existing.attr.revision === undefined) throw new SsconvertError("capability-denied", "Filesystem revision is required for output publication");
        await fs.access(existing.ino, 2, { signal });
      }
      check();
      const mode = existing ? (existing.attr.mode ?? 0o666) & 0o7777 : 0o666 & ~(context.environment.umask ?? 0o022);
      const selected = context.environment.env.TMPDIR || cwd;
      const directory = selected.startsWith("/") ? selected : `${cwd}/${selected}`;
      const parent = await resolveFusePath(fs, directory, { signal });
      check();
      if (parent.attr.type !== "directory") throw new FsError("ENOTDIR", { path: directory });
      const scratch = await fs.createAnonymous(parent.ino, 0o600, { signal });
      await parent.forget();
      check();
      let size = 0n;
      const consume = async (source: ByteSource) => {
        for await (const bytes of source) {
          check();
          await writeBytes(bytes, async data => {
            for (let offset = 0; offset < data.byteLength;) {
              check();
              const count = await fs.write!(scratch.ino, scratch.fh, size, data.subarray(offset, offset + 64 * 1024), { signal });
              if (!count) throw new FsError("EIO", { syscall: "write", message: "output write made no progress" });
              offset += count; size += BigInt(count);
            }
          }, signal);
        }
      };
      const writeStream = async (source: ByteSource) => {
        check();
        const pending = writes.then(() => consume(source)).catch(async error => {
          failure ??= { error };
          if (!signal.aborted && error && typeof error === "object" && "code" in error && error.code === "ENOSPC") {
            await context.diagnostic?.({ code: "close-error", severity: "error", message: "  ==> Failed to close file: No space left on device" });
            throw new SsconvertError("io", "E Failed to close file: No space left on device");
          }
          throw error;
        });
        writes = pending;
        void pending.catch(() => {});
        return pending;
      };
      return {
        abort,
        write: bytes => writeStream([bytes]),
        writeStream,
        async close() {
          check();
          try {
            await writes;
            check();
            closed = true;
            const source = (async function* () {
              for (let offset = 0n; offset < size;) {
                signal.throwIfAborted();
                const remaining = size - offset;
                const bytes = await fs.read(scratch.ino, scratch.fh, offset, Number(remaining < 65536n ? remaining : 65536n), { signal });
                if (!bytes.byteLength) throw new FsError("EIO", { syscall: "read", message: "output staging read made no progress" });
                offset += BigInt(bytes.byteLength);
                yield bytes;
              }
            })();
            await fs.publish!(target.parent, target.name, source, {
              expected: existing?.attr.revision ?? null, ancestors: target.ancestors, mode, signal,
            });
          } catch (error) {
            failure ??= { error };
            signal.throwIfAborted();
            if (error && typeof error === "object" && "code" in error && error.code === "EACCES") {
              await context.diagnostic?.({ code: "publication-error", severity: "error", message: "  ==> Permission denied" });
              throw new SsconvertError("io", "E Permission denied");
            }
            throw error;
          } finally {
            closed = true;
            await fs.destroy().catch(error => { if (!failure) throw error; });
          }
        }
      };
    } catch (error) {
      closed = true;
      await fs.destroy().catch(() => {});
      signal.throwIfAborted();
      ioFailure(error, uri, "write", typeof filename === "string" ? filename : uri);
    } finally {
      acquired();
    }
  };
}

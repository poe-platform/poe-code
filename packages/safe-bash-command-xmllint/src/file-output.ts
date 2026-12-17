import { FsError, resolveFusePublicationTarget, scopeFuseFileSystem, type FuseInode, type FuseRevision, type FuseAncestorBinding } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { CommandContext } from "safe-bash-contracts";
import { XmlQueryLimitError } from "safe-bash-xml-engine/limits";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";

/** Generate privately and publish against the retained destination revision. */
export class XmlFileOutput {
  private readonly fs;
  private readonly storage: PagedStorage;
  private readonly start: number;
  private target: { parent: FuseInode; name: Uint8Array; expected: FuseRevision | null; ancestors: readonly FuseAncestorBinding[]; mode: number } | undefined;
  private size = 0;
  private closing: Promise<void> | undefined;
  private initialized: Promise<void> | undefined;
  private active: Promise<void> | undefined;

  constructor(private readonly context: CommandContext, private readonly path: string) {
    this.fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    this.storage = new PagedStorage({ ...context, fs: this.fs });
    this.start = this.storage.allocate(0);
    context.registerCleanup?.(() => this.close());
  }

  private async initialize(): Promise<void> {
    const { signal } = this.context;
    const fs = this.fs;
    if (!fs.publish) throw new FsError("ENOTSUP", { path: this.path, syscall: "publish" });
    const resolved = await resolveFusePublicationTarget(fs, this.path, { signal });
    const entry = resolved.entry;
    if (entry) {
      if (entry.attr.type !== "file") throw new FsError(entry.attr.type === "directory" ? "EISDIR" : "EINVAL", { path: this.path });
      if (!entry.attr.revision) throw new FsError("ENOTSUP", { path: this.path, syscall: "publish" });
      if (entry.attr.preserveIdentityPublication !== true) throw new FsError("ENOTSUP", { path: this.path, syscall: "publish" });
      this.target = { parent: resolved.parent, name: resolved.name, expected: entry.attr.revision,
        ancestors: resolved.ancestors, mode: (entry.attr.mode ?? 0o666) & 0o7777 };
    } else {
      if ((await fs.getattr(resolved.parent, undefined, { signal })).atomicPublication !== true) throw new FsError("ENOTSUP", { path: this.path, syscall: "publish" });
      this.target = { parent: resolved.parent, name: resolved.name, expected: null, ancestors: resolved.ancestors, mode: 0o666 };
    }
    signal.throwIfAborted();
  }

  write(bytes: Uint8Array): Promise<void> {
    if (this.closing) return Promise.reject(new FsError("EBADF", { path: this.path }));
    const task = (async () => {
      await (this.initialized ??= this.initialize());
      this.context.signal.throwIfAborted();
      for (let offset = 0; offset < bytes.length; offset += 16384) {
        const part = bytes.subarray(offset, offset + 16384);
        await this.storage.append(part);
        this.size += part.length;
      }
    })();
    this.active = task;
    return task;
  }

  finish(compress = false, maxOutputBytes = Infinity): Promise<void> {
    if (this.closing) return Promise.reject(new FsError("EBADF", { path: this.path }));
    const task = (async () => {
      await (this.initialized ??= this.initialize());
      const { signal } = this.context;
      signal.throwIfAborted();
      const target = this.target!;
      const { storage, start, size, context } = this;
      let source = (async function* () {
        for (let offset = 0; offset < size; offset += 16384) {
          const bytes = await storage.read(start + offset, Math.min(16384, size - offset));
          yield bytes;
        }
      })();
      const release = compress ? context.memoryBudget?.reserve(256 * 1024) : undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        if (compress) {
          const input = source;
          reader = new ReadableStream<BufferSource>({
            async pull(controller) {
              signal.throwIfAborted();
              const next = await input.next();
              if (next.done) controller.close();
              else controller.enqueue(next.value.slice());
            },
            async cancel() { await input.return(undefined); }
          }).pipeThrough(new CompressionStream("gzip")).getReader();
          const compressed = reader;
          source = (async function* () {
            let length = 0;
            while (true) {
              signal.throwIfAborted();
              const next = await compressed.read();
              if (next.done) break;
              length += next.value.length;
              if (length > maxOutputBytes) throw new XmlQueryLimitError("maxOutputBytes");
              yield next.value;
            }
          })();
        }
        const counted = (async function* () {
          for await (const bytes of source) {
            await writeFileOutput(context, bytes, async () => {});
            yield bytes;
          }
        })();
        await this.fs.publish!(target.parent, target.name, counted, { expected: target.expected,
          mode: target.mode, ancestors: target.ancestors, preserveIdentity: target.expected !== null, signal });
      } finally {
        try { await reader?.cancel(); } finally { reader?.releaseLock(); release?.(); }
      }
    })();
    this.active = task;
    return task;
  }

  close(): Promise<void> {
    return this.closing ??= (async () => {
      await this.active?.catch(() => {});
      await this.initialized?.catch(() => {});
      const failures: unknown[] = [];
      try { await this.storage.close(); } catch (error) { failures.push(error); }
      try { await this.fs.destroy(); } catch (error) { failures.push(error); }
      if (failures.length) throw new AggregateError(failures, "XML output cleanup failed");
    })();
  }
}

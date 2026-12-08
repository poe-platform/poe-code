import type { CommandContext } from "safe-bash-contracts/command";
import {resolveFuseParent, toByteSource, type FuseStat} from "@poe-code/safe-fs/core";
import { FsError } from "safe-bash-contracts/errors";

export class Publication {
  readonly #context: CommandContext;
  readonly #pending = new Set<Promise<unknown>>();
  #closed = false;
  #cleanupFailure: {reason: unknown} | undefined;
  #closing: Promise<void> | undefined;
  constructor(context: CommandContext) { this.#context = context; }
  async track<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error("ExifTool invocation closed");
    this.#context.signal.throwIfAborted();
    const pending = Promise.resolve().then(operation);
    this.#pending.add(pending);
    try { return await pending; }
    finally { this.#pending.delete(pending); }
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    this.#closing = Promise.allSettled([...this.#pending]).then(() => {if (this.#cleanupFailure) throw this.#cleanupFailure.reason;});
    return this.#closing;
  }
  async publish(path: string, bytes: Uint8Array, expected: FuseStat | null, inPlace: boolean): Promise<void> {
    await this.track(async () => {
      const { fs, signal } = this.#context;
      if (!fs.publish || expected && !expected.revision) throw new FsError("ENOTSUP");
      if (inPlace && !expected) throw new FsError("EINVAL");
      const preserveIdentity = inPlace && expected?.preserveIdentityPublication !== false;
      if (!preserveIdentity && expected && expected.nlink !== 1n) throw new Error("VFS hardlink replacement is not yet supported");
      const parent = await resolveFuseParent(fs, path, {signal});
      let failed = false;
      try {
        const entry = await fs.publish(parent.ino, parent.name, toByteSource(bytes), {
          expected: expected?.revision ?? null, signal, ancestors: parent.ancestors,
          ...(expected?.mode === undefined ? {} : {mode: expected.mode & 0o7777}),
          ...(preserveIdentity ? {preserveIdentity: true} : {}),
        });
        try {await fs.forget(entry.ino, 1);} catch (reason) {this.#cleanupFailure ??= {reason}; throw reason;}
      } catch (reason) {failed = true; throw reason;}
      finally {
        await parent.forget().catch(reason => {this.#cleanupFailure ??= {reason}; if (!failed) return Promise.reject(reason);});
      }
    });
  }
}

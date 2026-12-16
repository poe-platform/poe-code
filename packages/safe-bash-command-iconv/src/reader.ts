import { readFuseFileStream, statFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError, resolvePath, type ByteSource } from "safe-bash-contracts";
import { pathText } from "./internal.js";
import { Lifecycle } from "./lifecycle.js";

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const viewBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
const viewOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const viewLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;

export class Reader {
  private iterator: AsyncIterator<Uint8Array> | undefined;
  ended = false;
  private retained = 0;
  private closed: Promise<void> | undefined;
  private content: Uint8Array | undefined;
  private readError: FsError | undefined;
  stage: "open" | "read" = "open";
  constructor(readonly name: string, readonly lifecycle: Lifecycle) { lifecycle.budget.retain(256); lifecycle.cleanup(this.close); }
  readonly close = (): Promise<void> => this.closed ??= Promise.resolve().then(async () => {
    try { if (!this.ended) await this.iterator?.return?.(); }
    finally {
      this.iterator = undefined; this.content = undefined;
      this.lifecycle.budget.retain(-this.retained - 256); this.retained = 0;
      this.lifecycle.forget(this.close);
    }
  });
  private copy(value: Uint8Array, pending: Uint8Array): Uint8Array {
    if (!(value instanceof Uint8Array)) throw new TypeError("iconv input requires bytes");
    const buffer = viewBuffer.call(value) as ArrayBuffer;
    const offset = viewOffset.call(value) as number;
    const size = viewLength.call(value) as number;
    this.lifecycle.assertOpen();
    this.lifecycle.budget.inputBytes(size);
    this.lifecycle.budget.retain(size + pending.length);
    try {
      const copy = new Uint8Array(pending.length + size);
      copy.set(pending);
      copy.set(new Uint8Array(buffer, offset, size), pending.length);
      this.retained += copy.length;
      return copy;
    } catch (error) {
      this.lifecycle.budget.retain(-size - pending.length);
      throw error;
    }
  }
  async open(): Promise<void> {
    const { budget } = this.lifecycle;
    await this.lifecycle.operation(async () => {
      let source: ByteSource;
            if (this.name === "-") { source = budget.context.stdin; this.stage = "read"; }
      else {
        if (this.name === "") throw new FsError("ENOENT", { path: "" });
        const cwd = budget.context.cwd;
        this.lifecycle.assertOpen();
        const path = resolvePath(cwd, pathText(this.name));
        const fs = scopeFuseFileSystem(budget.context.fs, () => this.lifecycle.assertOpen(), budget.signal);
          this.lifecycle.cleanup(() => fs.destroy());
        this.lifecycle.assertOpen();
        const stat = await statFusePath(fs, path, { signal: budget.signal });
          this.lifecycle.assertOpen();
        const type = stat.type;
        this.lifecycle.assertOpen();
        if (this.name.endsWith("/") && type !== "directory") throw new FsError("ENOTDIR", { path });
        this.stage = "read";
        if (type === "directory") { this.readError = new FsError("EISDIR", { path }); return; }
        if (type !== "file" && type !== "character") throw new FsError("ENOTSUP", { path });
        source = readFuseFileStream(fs, path, { signal: budget.signal, chunkSize: 16384 });
      }
      this.lifecycle.assertOpen();
      const factory = source[Symbol.asyncIterator];
      this.lifecycle.assertOpen();
      this.iterator = Reflect.apply(factory, source, []);
    });
  }
  async next(consumed: number): Promise<Uint8Array> {
    if (this.readError) throw this.readError;
    const { budget } = this.lifecycle;
    const remaining = (this.content?.length ?? 0) - consumed;
    budget.retain(remaining);
    const pending = this.content?.slice(consumed) ?? new Uint8Array();
    budget.retain(-this.retained);
    this.retained = remaining;
    this.content = pending;
    while (!this.ended) {
      const result = await this.lifecycle.operation(() => {
        const iterator = this.iterator!;
        const next = iterator.next;
        this.lifecycle.assertOpen();
        return Reflect.apply(next, iterator, []);
      });
      const done = result.done;
      this.lifecycle.assertOpen();
      if (done) { this.ended = true; this.iterator = undefined; break; }
      const value = result.value;
      this.lifecycle.assertOpen();
      const owned = this.copy(value, pending);
      budget.retain(-this.content.length);
      this.retained -= this.content.length;
      this.content = owned;
      { const cp = budget.checkpointWork(); if (cp) await cp; }
      if (owned.length > pending.length) return owned;
    }
    return this.content;
  }
}

export function fsDetail(error: FsError): string {
  const details: Partial<Record<FsError["code"], string>> = {
    EACCES: "Permission denied", EPERM: "Operation not permitted", ENOENT: "No such file or directory",
    EISDIR: "Is a directory", ENOTDIR: "Not a directory", EIO: "Input/output error", ELOOP: "Too many levels of symbolic links",
    ENAMETOOLONG: "File name too long", ENOTSUP: "Operation not supported",
  };
  return details[error.code] ?? error.message;
}

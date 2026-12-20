import type { CommandContext } from "safe-bash-contracts/command";
import {resolveFuseParent, statFusePath, mkdirFusePath, toByteSource, type FuseStat} from "@poe-code/safe-fs/core";
import { yieldTurn } from "safe-bash-contracts/yield";
import { outputPath, virtualPath } from "./paths.js";
import type { Resources } from "./resources.js";
import { FsError } from "safe-bash-contracts/errors";

export class Publication {
  readonly #context: CommandContext;
  readonly #pending = new Set<Promise<unknown>>();
  readonly #sequence = { file: -1, directory: -1 };
  readonly #directorySequences = new Map<string, number>();
  #closed = false;
  #cleanupFailure: {reason: unknown} | undefined;
  #closing: Promise<void> | undefined;
  constructor(context: CommandContext) { this.#context = context; }
  async track<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error("ExifTool invocation closed");
    this.#context.checkBudget?.();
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
  nextFile(file: string, resources: Resources): void {
    resources.admit("work", file.length + 1);
    resources.admit("retained", file.length * 2 + 64);
    const directory = file.slice(0, file.lastIndexOf("/") + 1);
    this.#sequence.file++;
    this.#sequence.directory = (this.#directorySequences.get(directory) ?? -1) + 1;
    this.#directorySequences.set(directory, this.#sequence.directory);
  }
  async output(format: string, file: string, bytes: Uint8Array, resources: Resources, mtimeNs?: bigint): Promise<number> {
    return this.track(async () => {
      const { fs, signal, cwd } = this.#context;
      let directories = 0;
      for (let copy = 0; ; copy++) {
        await yieldTurn(signal);
        const formatted = outputPath(format, file, copy, resources, this.#sequence);
        let path = virtualPath(cwd, formatted.path, resources);
        let directory = formatted.path.endsWith("/");
        try { directory ||= (await statFusePath(fs, path, { signal, followFinal: false })).type === "directory"; }
        catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
        if (directory) {
          formatted.path += (formatted.path.endsWith("/") ? "" : "/") + file.slice(file.lastIndexOf("/") + 1);
          path = virtualPath(cwd, formatted.path, resources);
        }
        const parent = path.slice(0, path.lastIndexOf("/")) || "/";
        this.#context.checkBudget?.();
        if (await mkdirFusePath(fs, parent, { signal, recursive: true })) directories++;
        try { await this.publish(path, bytes, null, false, mtimeNs); return directories; }
        catch (error) {
          if (!(error instanceof FsError) || error.code !== "EEXIST") throw error;
          if (!formatted.numbered) throw new Error("'" + formatted.path + "' already exists");
        }
      }
    });
  }
  async publish(path: string, bytes: Uint8Array, expected: FuseStat | null, inPlace: boolean, mtimeNs?: bigint): Promise<void> {
    await this.track(async () => {
      const { fs, signal } = this.#context;
      if (!fs.publish || expected && !expected.revision) throw new FsError("ENOTSUP");
      if (inPlace && !expected) throw new FsError("EINVAL");
      const preserveIdentity = inPlace && expected?.preserveIdentityPublication !== false;
      const parent = await resolveFuseParent(fs, path, {signal});
      let failed = false;
      try {
        this.#context.checkBudget?.();
        const entry = await fs.publish(parent.ino, parent.name, toByteSource(bytes), {
          expected: expected?.revision ?? null, signal, ancestors: parent.ancestors,
          ...(expected?.mode === undefined ? {} : {mode: expected.mode & 0o7777}),
          ...(mtimeNs === undefined ? {} : {mtimeNs}),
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

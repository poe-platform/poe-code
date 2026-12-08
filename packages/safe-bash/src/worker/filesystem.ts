import { BytePath, FsError, type FuseFileSystem, type FuseTreeCleanup, type FuseModeRestore, type PathLimits } from "@poe-code/safe-fs";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import type { ByteSource } from "../contracts/index.js";
import { filesystemOptionsIndex } from "./protocol.js";

type Method = keyof typeof filesystemOptionsIndex;
type Call = (operation: string, args: unknown[], signal?: AbortSignal, receive?: (value: unknown) => void) => Promise<unknown>;
export interface FilesystemData { root: unknown; pathLimits?: PathLimits | undefined; methods: Method[]; }

/** Tokens are translated once per invocation. Display metadata never grants authority. */
class Tokens {
  private readonly values = new Map<number, object>();
  private readonly ids = new WeakMap<object, number>();
  constructor(private readonly host: boolean, private readonly call?: Call) {}
  token(value: object, capability?: "cleanup" | "modeRestore"): unknown {
    let id = this.ids.get(value);
    if (id === undefined) { id = this.values.size + 1; this.ids.set(value, id); this.values.set(id, value); }
    return { fuseToken: id, ...(capability ? { [capability]: true } : {}) };
  }
  encode(value: unknown, field?: string): unknown {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Uint8Array) return value;
    if (value instanceof BytePath) return { fusePath: value.bytes() };
    if (this.ids.has(value)) return this.token(value);
    if (this.host && field && ["ino", "fh", "boundary", "revision", "identityDomain", "cleanup", "modeRestore"].includes(field)) return this.token(value, field === "cleanup" || field === "modeRestore" ? field : undefined);
    if (Array.isArray(value)) return value.map(item => this.encode(item));
    return { fuseRecord: Object.entries(value).map(([key, item]) => [key, this.encode(item, key)]) };
  }
  decode(value: unknown): unknown {
    if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value;
    if ("fuseRecord" in value) return Object.fromEntries((value.fuseRecord as [string, unknown][]).map(([key, item]) => [key, this.decode(item)]));
    if ("fusePath" in value) return new BytePath(value.fusePath as Uint8Array);
    if ("fuseToken" in value) {
      const id = value.fuseToken as number;
      if (!Number.isSafeInteger(id) || id <= 0) throw new FsError("EBADF");
      let token = this.values.get(id);
      if (!token) {
        if (this.host) throw new FsError("EBADF");
        token = "modeRestore" in value && value.modeRestore ? {
          restore: async () => { await this.call!("modeRestore.restore", [{ fuseToken: id }]); },
        } : "cleanup" in value && value.cleanup ? {
          remove: async (options?: { signal?: AbortSignal }) => { await this.call!("cleanup.remove", [{ fuseToken: id }, {}], options?.signal); },
          close: async () => { await this.call!("cleanup.close", [{ fuseToken: id }]); },
        } : Object.freeze({});
        this.values.set(id, token); this.ids.set(token, id);
      }
      return token;
    }
    if (Array.isArray(value)) return value.map(item => this.decode(item));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.decode(item)]));
  }
}

export function createFilesystemHost(backing: FuseFileSystem, signal: AbortSignal = new AbortController().signal,
  limits?: { handles: number; readBytes: number }) {
  const fs = scopeFuseFileSystem(backing, () => {}, signal);
  const tokens = new Tokens(true);
  const handles = new Set<object>();
  let acquiring = 0;
  const methods = (Object.keys(filesystemOptionsIndex) as Method[]).filter(method => typeof fs[method] === "function");
  const data: FilesystemData = { root: tokens.token(fs.root), pathLimits: fs.pathLimits, methods };
  const close = () => { signal.removeEventListener("abort", aborted); return fs.destroy(); };
  const aborted = () => { void close().catch(() => {}); };
  signal.addEventListener("abort", aborted, { once: true });
  if (signal.aborted) aborted();
  return {
    data,
    close,
    async invoke(operation: string, wire: unknown[], operationSignal?: AbortSignal, source?: (id: number) => ByteSource): Promise<unknown> {
      const args = tokens.decode(wire) as unknown[];
      if (operation === "modeRestore.restore") {
        await (args[0] as FuseModeRestore).restore();
        return;
      }
      if (operation === "cleanup.close" || operation === "cleanup.remove") {
        const cleanup = args[0] as FuseTreeCleanup;
        if (operation === "cleanup.close") await cleanup.close();
        else await cleanup.remove(operationSignal ? { signal: operationSignal } : undefined);
        return;
      }
      const method = operation as Method;
      if (!methods.includes(method)) throw new FsError("ENOTSUP");
      const index = filesystemOptionsIndex[method];
      if (index >= 0) {
        operationSignal?.throwIfAborted();
        args[index] = { ...(args[index] as object), ...(operationSignal ? { signal: operationSignal } : {}) };
      }
      if (method === "publish") {
        if (!source || typeof args[2] !== "number") throw new FsError("EINVAL");
        args[2] = source(args[2]);
      }
      if (method === "read" && limits) args[3] = Math.min(args[3] as number, limits.readBytes);
      const acquisition = ["open", "opendir", "create", "createAnonymous"].includes(method);
      if (acquisition) {
        if (limits && handles.size + acquiring >= limits.handles) throw new FsError("EMFILE", { message: "Filesystem handle limit exceeded" });
        acquiring++;
      }
      try {
        const result: unknown = await Reflect.apply(fs[method] as (...args: unknown[]) => unknown, fs, args);
        if (acquisition) handles.add((method === "open" || method === "opendir" ? result : (result as { fh: object }).fh) as object);
        if (method === "open" || method === "opendir" || method === "prepareTreeCleanup") return tokens.token(result as object, method === "prepareTreeCleanup" ? "cleanup" : undefined);
        return tokens.encode(result);
      } finally {
        if (acquisition) acquiring--;
        if (method === "release" || method === "releasedir") handles.delete(args[1] as object);
      }
    },
  };
}

export function createFilesystemClient(data: FilesystemData, call: Call,
  retainSource?: (source: ByteSource) => { id: number; close(): Promise<void> }): FuseFileSystem {
  const tokens = new Tokens(false, call);
  const fs = { root: tokens.decode(data.root), pathLimits: data.pathLimits } as FuseFileSystem;
  for (const method of data.methods) {
    Object.defineProperty(fs, method, { enumerable: true, value: async (...args: unknown[]) => {
      const index = filesystemOptionsIndex[method];
      const options = index < 0 ? undefined : args[index] as { signal?: AbortSignal } | undefined;
      const signal = options?.signal;
      if (index >= 0) {
        const { signal: ignoredSignal, ...portable } = options ?? {};
        args.length = index + 1;
        args[index] = portable;
      }
      let source: ReturnType<NonNullable<typeof retainSource>> | undefined;
      if (method === "publish") {
        if (!retainSource) throw new FsError("ENOTSUP");
        source = retainSource(args[2] as ByteSource);
        args[2] = source.id;
      }
      let receipt: unknown;
      let failed = false;
      try {
        await call(method, tokens.encode(args) as unknown[], signal, value => { receipt = tokens.decode(value); });
        return receipt;
      } catch (error) {
        failed = true;
        // Cancellation can arrive after acquisition. Retire every resource in
        // the rejected receipt; cleanup failure must not replace its reason.
        const cleanup: Promise<unknown>[] = [];
        if (receipt && typeof receipt === "object") {
          if (method === "open") cleanup.push(fs.release(args[0] as never, receipt as never));
          else if (method === "opendir") cleanup.push(fs.releasedir(args[0] as never, receipt as never));
          else if ("ino" in receipt) {
            if ("modeRestore" in receipt) await Promise.allSettled([(receipt.modeRestore as FuseModeRestore).restore()]);
            if ("fh" in receipt) cleanup.push(fs.release(receipt.ino as never, receipt.fh as never));
            if ("cleanup" in receipt) cleanup.push((receipt.cleanup as FuseTreeCleanup).close());
            cleanup.push(fs.forget(receipt.ino as never, 1));
          } else if (method === "prepareTreeCleanup") cleanup.push((receipt as FuseTreeCleanup).close());
        }
        await Promise.allSettled(cleanup);
        throw error;
      } finally {
        if (source) {
          if (failed) await Promise.allSettled([source.close()]);
          else await source.close();
        }
      }
    } });
  }
  return fs;
}

export function encodeWorkerFailure(reason: unknown): unknown {
  return reason instanceof Error ? { workerError: true, message: reason.message, name: reason.name,
    ...(reason instanceof FsError ? { code: reason.code, path: reason.path, syscall: reason.syscall, dest: reason.dest } : {}) } : reason;
}
export function decodeWorkerFailure(reason: unknown): unknown {
  if (!reason || typeof reason !== "object" || !("workerError" in reason) || !("message" in reason) || !("name" in reason)) return reason;
  const value = reason as { message: string; name: string; code?: ConstructorParameters<typeof FsError>[0]; path?: string; syscall?: string; dest?: string };
  const error = value.code ? new FsError(value.code, value) : new Error(value.message);
  error.message = value.message; error.name = value.name;
  return error;
}

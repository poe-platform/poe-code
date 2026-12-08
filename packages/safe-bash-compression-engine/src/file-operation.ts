import { FsError, scopeFileSystem } from "@poe-code/safe-fs/runtime-core";
import type { ByteSource, CommandContext, FileSystem, FsOptions } from "safe-bash-contracts";
import { inheritYieldCheckpoint } from "safe-bash-contracts/yield";

export class FileOperation {
  readonly signal: AbortSignal;
  readonly fs: FileSystem;
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly sources: (() => Promise<IteratorResult<Uint8Array>>)[] = [];
  private closing: Promise<void> | undefined;
  private readonly caller: AbortSignal;

  constructor(context: CommandContext, cleanup?: () => Promise<void>) {
    this.caller = context.signal;
    this.signal = this.controller.signal;
    this.caller.throwIfAborted();
    inheritYieldCheckpoint(this.caller, this.signal);
    const filesystem = context.fs;
    this.caller.throwIfAborted();
    const originalFuse = filesystem.fuse;
    const backing = originalFuse === undefined ? undefined
      : scopeFileSystem(Object.create(filesystem, { fuse: { value: originalFuse } }) as FileSystem, () => this.check(), this.signal).fuse;
    const invoke = <Value>(settings: FsOptions | undefined, start: (options: FsOptions) => Promise<Value>,
      cleanup?: (value: Value) => Promise<void>): Promise<Value> => {
      if (this.closing) return Promise.reject(new FsError("EBADF"));
      const snapshot = { ...settings };
      return this.run(async () => {
        const signal = snapshot.signal ? AbortSignal.any([snapshot.signal, this.signal]) : this.signal;
        signal.throwIfAborted();
        const value = await start({ ...snapshot, signal });
        try { this.check(); signal.throwIfAborted(); return value; }
        catch (error) {
          if (cleanup) { try { await cleanup(value); } catch { /* Preserve the operation failure. */ } }
          throw error;
        }
      });
    };
    const fuse: FileSystem["fuse"] = backing && {
      root: backing.root,
      destroy: () => this.close(),
      ...(backing.pathLimits === undefined ? {} : { pathLimits: backing.pathLimits }),
      lookup: (parent, name, settings) => {
        const ownedName = name instanceof Uint8Array ? new Uint8Array(name) : name;
        return invoke(settings, options => backing.lookup(parent, ownedName, options), entry => backing.forget(entry.ino, 1));
      },
      getattr: (ino, fh, settings) => invoke(settings, options => backing.getattr(ino, fh, options)),
      access: (ino, mask, settings) => invoke(settings, options => backing.access(ino, mask, options)),
      open: (ino, settings) => invoke(settings, options => backing.open(ino, options), fh => backing.release(ino, fh)),
      read: (ino, fh, offset, size, settings) => invoke(settings, options => backing.read(ino, fh, offset, size, options)),
      readlink: (ino, settings) => invoke(settings, options => backing.readlink(ino, options)),
      opendir: (ino, settings) => invoke(settings, options => backing.opendir(ino, options), dh => backing.releasedir(ino, dh)),
      readdir: (ino, dh, offset, maximum, settings) => invoke(settings, options => backing.readdir(ino, dh, offset, maximum, options)),
      releasedir: (ino, dh) => this.closing ? Promise.reject(new FsError("EBADF")) : backing.releasedir(ino, dh),
      release: (ino, fh) => this.closing ? Promise.reject(new FsError("EBADF")) : backing.release(ino, fh),
      forget: (ino, count) => this.closing ? Promise.reject(new FsError("EBADF")) : backing.forget(ino, count),
    };
    this.fs = new Proxy(Object.create(filesystem) as FileSystem, {
      get: (_target, key) => {
        this.check();
        if (key === "fuse") return fuse;
        const value: unknown = Reflect.get(filesystem, key, filesystem);
        this.check();
        return typeof value === "function" ? (...args: unknown[]) => {
          this.check();
          const result: unknown = Reflect.apply(value, filesystem, args);
          return key === "readStream" ? this.ownSource(result as ByteSource) : result;
        } : value;
      },
    });
    let outcomeClaimed = false;
    let registeredClosing: Promise<void> | undefined;
    const abort = (): void => { void retire().catch(() => {}); };
    const retire = (): Promise<void> => {
      if (!this.closing) {
        this.closing = Promise.resolve().then(async () => {
          let failed = false;
          try {
            const sources = Promise.allSettled(this.sources.map(close => close()));
            await Promise.allSettled([...this.pending]);
            const outcomes = await sources;
            await cleanup?.();
            const failures = outcomes.filter(outcome => outcome.status === "rejected").map(outcome => outcome.reason);
            if (failures.length === 1) throw failures[0];
            if (failures.length) throw new AggregateError(failures, "Compression source cleanup failed");
          } catch (error) {
            failed = true;
            throw error;
          } finally {
            try {
              await Promise.resolve().then(() => backing?.destroy()).catch(error => { if (!failed) throw error; });
            } finally { this.caller.removeEventListener("abort", abort); }
          }
        });
        void this.closing.catch(() => {});
        this.controller.abort(this.caller.aborted ? this.caller.reason : new Error("Compression file operation is closed"));
      }
      return this.closing;
    };
    this.close = (): Promise<void> => {
      outcomeClaimed = true;
      return retire();
    };
    const register = context.registerCleanup;
    this.check();
    if (register) Reflect.apply(register, context, [(): Promise<void> => {
      registeredClosing ??= retire().catch(error => {
        if (!outcomeClaimed) throw error;
      });
      void registeredClosing.catch(() => {});
      return registeredClosing;
    }]);
    this.check();
    this.caller.addEventListener("abort", abort, { once: true });
    if (this.caller.aborted) abort();
  }

  readonly close: () => Promise<void>;

  check(): void {
    this.caller.throwIfAborted();
    this.signal.throwIfAborted();
  }

  async run<Value>(start: () => Value | PromiseLike<Value>): Promise<Value> {
    this.check();
    const pending = Promise.resolve().then(() => { this.check(); return start(); });
    this.pending.add(pending);
    try { return await pending; }
    finally { this.pending.delete(pending); }
  }

  ownSource(source: ByteSource): ByteSource {
    let iterator: AsyncIterator<Uint8Array> | undefined = undefined;
    let closing: Promise<IteratorResult<Uint8Array>> | undefined;
    const close = (): Promise<IteratorResult<Uint8Array>> => {
      closing ??= Promise.resolve().then(async () => {
        const method = iterator?.return;
        return method ? await Reflect.apply(method, iterator, []) : { done: true as const, value: undefined };
      });
      void closing.catch(() => {});
      return closing;
    };
    this.sources.push(close);
    const factory = source[Symbol.asyncIterator];
    iterator = Reflect.apply(factory, source, []) as AsyncIterator<Uint8Array>;
    this.check();
    let claimed = false;
    return {
      [Symbol.asyncIterator]: () => {
        this.check();
        if (claimed) throw new Error("Compression input was already acquired");
        claimed = true;
        return {
          next: async () => {
            this.check();
            if (closing) throw new Error("Compression input is closed");
            const method = iterator!.next;
            this.check();
            const result = await Reflect.apply(method, iterator, []);
            this.check();
            const done = result.done;
            this.check();
            const value = result.value;
            this.check();
            return done ? { done: true as const, value } : { done: false as const, value };
          },
          return: close,
        };
      },
    };
  }
}

import { FsError } from "@poe-code/safe-fs/contracts";
import type { CommandInput } from "./command.js";
import type { FuseStat } from "./filesystem.js";
import type { FuseFileInfo, FuseReadiness, FuseRevision, FuseDescriptorSource, FsOptions } from "@poe-code/safe-fs/runtime-core";

export type DescriptorRight = "read" | "write" | "seek" | "stat";

/** Borrow one admitted open description. Closing a lease drains its work without
 * closing the shell descriptor. Duplicates retain one identity and cursor. */
export interface DescriptorLease {
  readonly identity: object;
  readonly position?: number;
  readonly consumerClosed?: AbortSignal;
  read?: CommandInput["read"];
  write?(bytes: Uint8Array, signal: AbortSignal): Promise<number>;
  seek?: NonNullable<CommandInput["seek"]>;
  /** Validate an expected revision through the owner of this retained description. */
  stat?(signal: AbortSignal, expected?: FuseRevision): Promise<FuseStat>;
  fileInfo?(signal: AbortSignal): Promise<FuseFileInfo | undefined>;
  seekEnd?(signal: AbortSignal): Promise<bigint>;
  probeRead?(signal: AbortSignal): Promise<FuseReadiness>;
  close(): Promise<void>;
}

export interface AdmittedHandles {
  acquire(fd: number, rights: readonly DescriptorRight[], signal: AbortSignal): Promise<DescriptorLease>;
}

export function createAdmittedFuseSource(handles: AdmittedHandles, fd: number, maxInputBytes: number, failInputLimit: () => never, cleanupFailures: unknown[]): FuseDescriptorSource {
  const identity = {};
  let turn = Promise.resolve();
  const source: FuseDescriptorSource = {
    identity,
    async getattr(options) {
      const signal = options?.signal ?? new AbortController().signal;
      const lease = await handles.acquire(fd, ["stat"], signal);
      let failed = false;
      let primary: unknown;
      let stat: FuseStat | undefined;
      try {
        signal.throwIfAborted();
        if (!lease.stat) throw new FsError("ENOTSUP");
        stat = await lease.stat(signal, options?.expected);
        signal.throwIfAborted();
      } catch (error) { failed = true; primary = error; }
      try { await lease.close(); }
      catch (error) {
        if (!failed) throw error;
        if (!Object.is(error, primary)) cleanupFailures.push(error);
      }
      if (failed) throw primary;
      signal.throwIfAborted();
      return stat!;
    },
    async access(mask, options) {
      if (options?.synchronization !== undefined) throw new FsError("ENOTSUP");
      if (mask & 1) throw new FsError("EACCES");
      const rights: DescriptorRight[] = [];
      if (mask & 4) rights.push("read");
      if (mask & 2) rights.push("write");
      const lease = await handles.acquire(fd, rights.length ? rights : ["stat"], options?.signal ?? new AbortController().signal);
      await lease.close();
    },
    async open(options = {}) {
      if (options.synchronization !== undefined) throw new FsError("ENOTSUP");
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      const inspection = await handles.acquire(fd, ["stat"], signal);
      let seekable: boolean | undefined;
      let inspectionFailed = false;
      let inspectionFailure: unknown;
      try {
        signal.throwIfAborted();
        try { seekable = (await inspection.fileInfo?.(signal))?.seekable; }
        catch (error) { if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error; }
        signal.throwIfAborted();
      } catch (error) { inspectionFailed = true; inspectionFailure = error; }
      try { await inspection.close(); }
      catch (error) {
        if (!inspectionFailed) throw error;
        if (!Object.is(error, inspectionFailure)) cleanupFailures.push(error);
      }
      if (inspectionFailed) throw inspectionFailure;
      signal.throwIfAborted();
      const rights: DescriptorRight[] = ["stat"];
      if (options.access !== "write") rights.push("read");
      if (options.access !== undefined && options.access !== "read") rights.push("write");
      if (seekable) rights.push("seek");
      const lease = await handles.acquire(fd, rights, signal);
      try {
        signal.throwIfAborted();
        try { seekable = (await lease.fileInfo?.(signal))?.seekable; }
        catch (error) {
          if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
          seekable = undefined;
        }
        signal.throwIfAborted();
      } catch (error) {
        try { await lease.close(); }
        catch (cleanup) { if (!Object.is(cleanup, error)) cleanupFailures.push(cleanup); }
        throw error;
      }
      let position = 0n;
      let received = 0;
      let closing: Promise<void> | undefined;
      const run = <T>(offset: bigint | undefined, caller: FsOptions | undefined, action: (signal: AbortSignal) => Promise<T>): Promise<T> => {
        if (closing) return Promise.reject(new FsError("EBADF"));
        const operation = turn.then(async () => {
          const combined = caller?.signal ? AbortSignal.any([signal, caller.signal]) : signal;
          combined.throwIfAborted();
          if (offset !== undefined) {
            if (offset < 0n) throw new FsError("EINVAL");
            if (seekable) {
              if (!lease.seek) throw new FsError("ENOTSUP");
              if (offset > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL");
              await lease.seek(Number(offset), combined);
            } else if (offset !== position) throw new FsError(seekable === false ? "ESPIPE" : "ENOTSUP");
          }
          return action(combined);
        });
        turn = operation.then(() => {}, () => {});
        return operation;
      };
      return {
        getattr(caller) { return run(undefined, caller, combined => {
          if (!lease.stat) throw new FsError("ENOTSUP");
          return lease.stat(combined, caller?.expected);
        }); },
        fileInfo(caller) { return run(undefined, caller, async combined => {
          const info = await lease.fileInfo?.(combined);
          if (!info) throw new FsError("ENOTSUP");
          return info;
        }); },
        seekEnd(caller) { return run(undefined, caller, combined => {
          if (!lease.seekEnd) throw new FsError("ENOTSUP");
          return lease.seekEnd(combined);
        }); },
        probeRead(caller) { return run(undefined, caller, combined => {
          if (!lease.probeRead) throw new FsError("ENOTSUP");
          return lease.probeRead(combined);
        }); },
        read(offset, size, caller) { return run(offset, caller, async combined => {
          if (!lease.read) throw new FsError("EBADF");
          const result = await lease.read(size, combined);
          const bytes = result.done ? new Uint8Array() : result.value;
          if (!(bytes instanceof Uint8Array) || bytes.length > size) throw new FsError("EIO");
          if (bytes.length > maxInputBytes - received) failInputLimit();
          received += bytes.length;
          position = offset + BigInt(bytes.length);
          return bytes;
        }); },
        write(offset, bytes, caller) { return run(offset, caller, async combined => {
          if (!lease.write) throw new FsError("EBADF");
          const count = await lease.write(bytes, combined);
          if (!Number.isSafeInteger(count) || count < 0 || count > bytes.length) throw new FsError("EIO");
          position = offset + BigInt(count);
          return count;
        }); },
        release() {
          if (!closing) {
            controller.abort(new FsError("EBADF"));
            closing = turn.then(() => lease.close());
          }
          return closing;
        },
      };
    },
  };
  return source;
}

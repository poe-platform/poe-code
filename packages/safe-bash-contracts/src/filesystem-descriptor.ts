import { FsError, openFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { BytePath } from "@poe-code/safe-fs/contracts";
import type { FuseInode, FuseAppendResult, FuseAttributes, FuseStat, FuseFileInfo, FuseReadiness, FuseTreeCleanup, FuseGetattrOptions, FsOptions, OpenFuseFileOptions, FuseReleaseOptions } from "@poe-code/safe-fs/runtime-core";
import { assertCountedFileOutput, budgetedFileOutput, filesystemOutputBudgets, writeFileOutputCounted, type FileOutputContext } from "./filesystem-output-budget.js";
import { addAbortSignalWaiter, combineManagedSignals, isManagedAbortSignal, releaseCombinedSignal, removeAbortSignalWaiter } from "./runtime-control.js";

export interface CommandFileDescriptor {
  readonly ino: FuseInode;
  readonly attr: FuseStat;
  /** Caller-owned authority, independent of release; close or remove it explicitly. */
  readonly cleanup?: FuseTreeCleanup;
  getattr(options?: FuseGetattrOptions): Promise<FuseStat>;
  fileInfo(options?: FsOptions): Promise<FuseFileInfo | undefined>;
  probeRead?(options?: FsOptions): Promise<FuseReadiness>;
  seekEnd(options?: FsOptions): Promise<bigint>;
  read(offset: bigint, size: number, options?: FsOptions): Promise<Uint8Array>;
  write(offset: bigint, bytes: Uint8Array, options?: FsOptions & { readonly recordEnds?: readonly number[] }): Promise<number>;
  append(bytes: Uint8Array, options?: FsOptions & { readonly recordEnds?: readonly number[] }): Promise<FuseAppendResult>;
  setattr(changes: FuseAttributes, options?: FsOptions): Promise<FuseStat>;
  flush(options?: FsOptions): Promise<void>;
  fsync(dataOnly: boolean, options?: FsOptions): Promise<void>;
  release(options?: FuseReleaseOptions): Promise<void>;
  acknowledgeReleaseFailure(reason: unknown): boolean;
}

/** Enroll cleanup before acquisition and keep admitted operations owned until
 * their retained handle settles. No operation reopens the file by pathname. */
export async function openCommandFile(
  context: FileOutputContext & { readonly descriptorCleanup?: "caller" },
  target: string | BytePath, options: OpenFuseFileOptions,
): Promise<CommandFileDescriptor> {
  const path = typeof target === "string" ? target : new TextDecoder("utf-8", { ignoreBOM: true }).decode(target.bytes());
  const { fs, cleanupFailurePrioritySignal } = context;
  const openSignal = options.signal;
  const registerCleanup = context.outputBudget === "independent" ? undefined : context.registerCleanup;
  let alreadyBudgeted = false;
  let file: Awaited<ReturnType<typeof openFuseFile>> | undefined;
  let cleanup: FuseTreeCleanup | undefined;
  let accepting = true;
  let acquiring = true;
  const acquisitionController = new AbortController();
  let closing: Promise<void> | undefined;
  let closeFailure: { reason: unknown; acknowledged: boolean; drained: boolean } | undefined;
  const acquisitionCleanupFailures: unknown[] = [];
  let work: Promise<void> = Promise.resolve();
  let acquisitionSettled: (() => void) | undefined;
  let acquired: Promise<void> | undefined;
  const settleAcquisition = (): void => { acquiring = false; acquisitionSettled?.(); };
  let scope: AbortSignal | undefined;
  const callerSignals = new Map<AbortSignal, AbortSignal>();
  const release = (options?: FuseReleaseOptions): Promise<void> => {
    accepting = false;
    if (acquiring) acquisitionController.abort(scope?.aborted ? scope.reason : new FsError("EBADF", { syscall: "open", path, message: "file descriptor is closed" }));
    closing ??= (async () => {
      if (acquiring) {
        acquired ??= new Promise<void>(resolve => { acquisitionSettled = resolve; });
        await acquired;
      }
      await work;
      const retained = file;
      file = undefined;
      try {
        await retained?.release(options);
        if (acquisitionCleanupFailures.length === 1) throw acquisitionCleanupFailures[0];
        if (acquisitionCleanupFailures.length > 1) throw new AggregateError(acquisitionCleanupFailures, "File acquisition cleanup failed");
      }
      catch (reason) { closeFailure = { reason, acknowledged: false, drained: false }; throw reason; }
      finally {
        if (scope && isManagedAbortSignal(scope)) removeAbortSignalWaiter(scope, aborted);
        else scope?.removeEventListener("abort", aborted);
        for (const combined of callerSignals.values()) releaseCombinedSignal(combined);
        callerSignals.clear();
        if (scope && scope !== context.signal) releaseCombinedSignal(scope);
        if (closeFailure) closeFailure.drained = true;
      }
    })();
    void closing.catch(() => {});
    return closing;
  };
  const aborted = (): void => { void release({ discard: true }).catch(() => {}); };
  const check = (signal?: AbortSignal): void => {
    context.signal.throwIfAborted();
    openSignal?.throwIfAborted();
    scope?.throwIfAborted();
    signal?.throwIfAborted();
  };
  const run = <Result>(forwarded: FsOptions,
    action: (retained: NonNullable<typeof file>, controls: FsOptions) => Promise<Result>, mutation = false): Promise<Result> => {
    const signal = forwarded.signal;
    try {
      check(signal);
      if (!accepting) throw new FsError("EBADF", { path });
    } catch (error) { return Promise.reject(error); }
    const operation = work.then(async () => {
      check(signal);
      let combined = scope!;
      if (signal && signal !== scope) {
        // Work is serialized. Keep alternating callers hot without retaining every past caller.
        const cached = callerSignals.get(signal);
        if (cached) callerSignals.delete(signal);
        else if (callerSignals.size === 2) {
          const [oldest, previous] = callerSignals.entries().next().value!;
          callerSignals.delete(oldest);
          releaseCombinedSignal(previous);
        }
        combined = cached ?? combineManagedSignals(scope!, signal);
        callerSignals.set(signal, combined);
      }
      const controls = { signal: combined };
      try {
        const result = await action(file!, controls);
        if (!mutation || !context.preserveWriteReceipt) check(signal);
        return result;
      } catch (error) { check(signal); throw error; }
    });
    work = operation.then(() => {}, () => {});
    return operation;
  };
  const admittedRecords = (bytes: Uint8Array, recordEnds?: readonly number[]): Uint8Array => {
    if (!recordEnds?.length) return bytes;
    const budget = registerCleanup && filesystemOutputBudgets.get(registerCleanup);
    // Select and reserve in the same turn, including atomic append. Opaque or
    // already-budgeted destinations keep their original record admissions.
    const available = alreadyBudgeted ? 0 : budget ? budget.remainingBytes?.() ?? 0 : Infinity;
    let end = recordEnds[0]!;
    for (const boundary of recordEnds) {
      if (boundary > available) break;
      end = boundary;
    }
    return bytes.subarray(0, end);
  };
  try {
    if (context.descriptorCleanup !== "caller") context.registerCleanup?.(async () => {
      try { await release({ discard: true }); }
      catch (reason) {
        if (!closeFailure?.drained || !closeFailure.acknowledged || !Object.is(reason, closeFailure.reason)) {
          if (cleanupFailurePrioritySignal === undefined) check();
          else cleanupFailurePrioritySignal.throwIfAborted();
          throw reason;
        }
      }
      check();
    });
    const request = { ...options };
    scope = openSignal ? combineManagedSignals(context.signal, openSignal) : context.signal;
    if (isManagedAbortSignal(scope)) addAbortSignalWaiter(scope, aborted);
    else scope.addEventListener("abort", aborted, { once: true });
    check();
    if (!accepting) throw new FsError("EBADF", { syscall: "open", path });
    const access = request.access ?? (request.flag === "r" ? "read" : "write");
    if (access !== "read" && context.outputBudget !== "independent") assertCountedFileOutput(context);
    const acquisition = combineManagedSignals(scope, acquisitionController.signal);
    try {
      file = await openFuseFile(fs, target, { ...request, signal: acquisition, cleanupFailures: acquisitionCleanupFailures });
    } finally {
      releaseCombinedSignal(acquisition);
    }
    cleanup = file.cleanup;
    const budgeted = (fs as typeof fs & { [budgetedFileOutput]?: (path: string) => boolean })[budgetedFileOutput];
    // This only recognizes ASCII shell descriptor paths; replacement characters
    // cannot alias one, and the retained native handle keeps byte-path authority.
    alreadyBudgeted = budgeted?.(new TextDecoder("utf-8", { ignoreBOM: true }).decode(file.canonicalPath.bytes())) ?? false;
    const probeRead = fs.probeRead;
    if (probeRead !== undefined && typeof probeRead !== "function") throw new FsError("ENOTSUP", { syscall: "probeRead", path });
    settleAcquisition();
    check();
    if (!accepting) throw new FsError("EBADF", { syscall: "open", path });
    return {
      ino: file.ino,
      attr: file.attr,
      ...(cleanup ? { cleanup } : {}),
      getattr: (forwarded = {}) => run(forwarded, (held, controls) => fs.getattr(held.ino, held.fh, { ...forwarded, ...controls })),
      fileInfo: (forwarded = {}) => run(forwarded, async (held, controls) => {
        try { return await fs.fileInfo?.(held.ino, held.fh, controls); }
        catch (error) {
          if (error instanceof FsError && error.code === "ENOTSUP") return undefined;
          throw error;
        }
      }),
      ...(probeRead ? { probeRead: (forwarded: FsOptions = {}) => run(forwarded, async (held, controls) => {
        const readiness = await probeRead.call(fs, held.ino, held.fh, controls);
        if (readiness !== "ready" && readiness !== "blocked" && readiness !== "unknown") throw new FsError("EIO", { syscall: "probeRead", path });
        return readiness;
      }) } : {}),
      seekEnd: (forwarded = {}) => run(forwarded, (held, controls) => {
        const seekEnd = fs.seekEnd;
        check(controls.signal);
        if (!seekEnd) throw new FsError("ENOTSUP", { syscall: "seekEnd", path });
        return seekEnd.call(fs, held.ino, held.fh, controls);
      }),
      read: (offset, size, forwarded = {}) => run(forwarded, (held, controls) => {
        if (access === "write") throw new FsError("EBADF", { syscall: "read", path });
        return fs.read(held.ino, held.fh, offset, size, controls);
      }),
      write: (offset, bytes, forwarded = {}) => run(forwarded, (held, controls) => {
        if (access === "read") throw new FsError("EBADF", { syscall: "write", path });
        if (!fs.write) throw new FsError("ENOTSUP", { syscall: "write", path });
        bytes = admittedRecords(bytes, forwarded.recordEnds);
        const chunk = forwarded.recordEnds?.length ? bytes.subarray(0, 4 * 1024 * 1024) : bytes;
        return writeFileOutputCounted(alreadyBudgeted ? { signal: controls.signal!, preserveWriteReceipt: context.preserveWriteReceipt === true } : { ...(registerCleanup === undefined ? {} : { registerCleanup }), signal: controls.signal!, preserveWriteReceipt: context.preserveWriteReceipt === true }, bytes,
          async () => {
            const count = await fs.write!(held.ino, held.fh, offset, chunk, controls);
            if (count > chunk.byteLength) throw new FsError("EIO", { syscall: "write", message: "invalid byte count" });
            return count;
          });
      }, true),
      append: (bytes, forwarded = {}) => run(forwarded, async (held, controls) => {
        if (access === "read") throw new FsError("EBADF", { syscall: "append", path });
        if (!fs.append) throw new FsError("ENOTSUP", { syscall: "append", path });
        bytes = admittedRecords(bytes, forwarded.recordEnds);
        const chunk = forwarded.recordEnds?.length ? bytes.subarray(0, 4 * 1024 * 1024) : bytes;
        let receipt!: FuseAppendResult;
        await writeFileOutputCounted(alreadyBudgeted ? { signal: controls.signal!, preserveWriteReceipt: context.preserveWriteReceipt === true } : { ...(registerCleanup === undefined ? {} : { registerCleanup }), signal: controls.signal!, preserveWriteReceipt: context.preserveWriteReceipt === true }, bytes, async () => {
          receipt = await fs.append!(held.ino, held.fh, chunk, controls);
          if (receipt.count > chunk.byteLength) throw new FsError("EIO", { syscall: "write", message: "invalid byte count" });
          return receipt.count;
        });
        return receipt;
      }, true),
      setattr: (changes, forwarded = {}) => run(forwarded, (held, controls) => {
        if (!fs.setattr) throw new FsError("ENOTSUP", { syscall: "setattr", path });
        return fs.setattr(held.ino, changes, held.fh, controls);
      }, true),
      flush: (forwarded = {}) => run(forwarded, async (held, controls) => { await fs.flush?.(held.ino, held.fh, controls); }, true),
      fsync: (dataOnly, forwarded = {}) => run(forwarded, (held, controls) => {
        if (!fs.fsync) throw new FsError("ENOTSUP", { syscall: "fsync", path });
        return fs.fsync(held.ino, held.fh, dataOnly, controls);
      }, true),
      release,
      acknowledgeReleaseFailure(reason) {
        if (!closeFailure || !Object.is(reason, closeFailure.reason)) return false;
        if (closeFailure.acknowledged) return true;
        if (context.signal.aborted || openSignal?.aborted || scope?.aborted) return false;
        closeFailure.acknowledged = true;
        return true;
      },
    };
  } catch (error) {
    settleAcquisition();
    await cleanup?.remove().catch(() => {});
    try { await release({ discard: true }); }
    catch (reason) {
      // No descriptor reached the caller, so its cleanup cannot report this failure.
      if (context.descriptorCleanup === "caller") context.registerCleanup?.(async () => {
        if (cleanupFailurePrioritySignal === undefined) check();
        else cleanupFailurePrioritySignal.throwIfAborted();
        throw reason;
      });
    }
    check();
    throw error;
  }
}

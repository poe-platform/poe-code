import { scopeFuseFileSystem, resolveFuseParent } from "@poe-code/safe-fs/runtime-core";
import type { BytePath, FsOptions, FuseEntry, FuseReleaseOptions } from "@poe-code/safe-fs";
import { FsError } from "./errors.js";
import { yieldTurn } from "./yield.js";
import { outputFailure, type ByteSink } from "./io.js";
import { abortManagedController, addAbortSignalWaiter, isManagedAbortSignal, registerManagedAbortSignal, removeAbortSignalWaiter } from "./runtime-control.js";

import { writeFileOutput, type FileOutputContext } from "./filesystem-output-budget.js";
import { openCommandFile, type CommandFileDescriptor } from "./filesystem-descriptor.js";
export { writeFileOutput, bindFileOutputBudget, assertCountedFileOutput, writeFileOutputCounted } from "./filesystem-output-budget.js";
export type { CountedFileWrite, FileOutputContext } from "./filesystem-output-budget.js";

export interface FileOutput {
  readonly sink: ByteSink;
  readonly signal: AbortSignal;
  readonly descriptor: CommandFileDescriptor;
  readonly position: bigint | undefined;
  enableAppend(): void;
  seek(position: bigint, options?: FsOptions): Promise<void>;
  writeRecords(chunks: readonly Uint8Array[]): Promise<void>;
  finish(): Promise<void>;
  abort(reason: unknown): Promise<void>;
}

export interface FileOutputOpenOptions {
  readonly flag: "w" | "a" | "wx";
  readonly mode?: number;
  readonly ownCleanup?: boolean;
}

export async function openFileOutput(context: FileOutputContext, target: string | BytePath, options: FileOutputOpenOptions): Promise<FileOutput> {
  const path = typeof target === "string" ? target : new TextDecoder("utf-8", { ignoreBOM: true }).decode(target.bytes());
  const { flag, mode, ownCleanup } = options;
  const { cleanupFailurePrioritySignal, registerCleanup } = context;
  if (flag !== "w" && flag !== "a" && flag !== "wx") throw new TypeError("Invalid descriptor output flag");
  const controller = new AbortController();
  registerManagedAbortSignal(controller.signal);
  if (context.signal.aborted) abortManagedController(controller, context.signal.reason);
  const signal = controller.signal;
  let descriptor: CommandFileDescriptor | undefined;
  let position: bigint | undefined = 0n;
  let append = flag === "a";
  let writeSteps = 0;
  let bytesSinceYield = 0;
  let accepting = true;
  let acquiring = true;
  let completed = false;
  let discarded = false;
  let failure: { reason: unknown; cancellation: boolean } | undefined;
  let retirementFailure: { reason: unknown } | undefined;
  let closeFailureAcknowledged = false;
  let writes: Promise<void> = Promise.resolve();
  let closing: Promise<void> | undefined;
  let finishing: Promise<void> | undefined;
  let aborting: Promise<void> | undefined;
  let acquired: (() => void) | undefined;
  let acquisition: Promise<void> | undefined;
  const settleAcquisition = (): void => {
    acquiring = false;
    acquired?.();
  };
  const check = (): void => {
    context.signal.throwIfAborted();
    if (failure) throw failure.reason;
    signal.throwIfAborted();
  };
  const retire = (options?: FuseReleaseOptions): Promise<void> => {
    accepting = false;
    closing ??= (async () => {
      if (acquiring) {
        acquisition ??= new Promise<void>(resolve => { acquired = resolve; });
        await acquisition;
      }
      await writes;
      discarded = options?.discard === true || failure !== undefined || signal.aborted;
      try { await descriptor?.release({ discard: discarded }); }
      catch (reason) { retirementFailure = { reason }; throw reason; }
      finally {
        if (isManagedAbortSignal(context.signal)) removeAbortSignalWaiter(context.signal, interrupted);
        else context.signal.removeEventListener("abort", interrupted);
      }
    })();
    void closing.catch(() => {});
    return closing;
  };
  const interrupted = (): void => {
    if (!controller.signal.aborted) {
      abortManagedController(controller, context.signal.reason);
    }
    void retire({ discard: true }).catch(() => {});
  };
  const cleanup = async (): Promise<void> => {
    await retire({ discard: !completed }).catch(() => {});
    if (retirementFailure && !closeFailureAcknowledged && (!failure || cleanupFailurePrioritySignal !== undefined && failure.cancellation)) {
      (cleanupFailurePrioritySignal ?? context.signal).throwIfAborted();
      throw retirementFailure.reason;
    }
  };
  try {
    registerCleanup?.(cleanup);
    if (isManagedAbortSignal(context.signal)) {
      addAbortSignalWaiter(context.signal, interrupted);
    } else {
      context.signal.addEventListener("abort", interrupted, { once: true });
    }
    check();
    descriptor = await openCommandFile({ fs: context.fs, ...(registerCleanup === undefined ? {} : { registerCleanup }),
      ...(context.outputBudget === undefined ? {} : { outputBudget: context.outputBudget }), signal, descriptorCleanup: "caller", preserveWriteReceipt: true,
      cleanupFailurePrioritySignal: cleanupFailurePrioritySignal ?? context.signal }, target,
      { access: "write", flag, writeOperation: flag === "a" ? "append" : "write", ...(mode === undefined ? {} : { mode }), ...(ownCleanup ? { ownCleanup: true } : {}) });
    settleAcquisition();
    check();
    if (!accepting) throw new FsError("EBADF", { path, syscall: "open" });
    const retained = descriptor;
    const forward = <Result>(options: FsOptions, action: (options: FsOptions) => Promise<Result>): Promise<Result> => {
      const caller = options.signal;
      try {
        context.signal.throwIfAborted();
        signal.throwIfAborted();
        caller?.throwIfAborted();
        if (!accepting) throw new FsError("EBADF", { path });
      } catch (reason) { return Promise.reject(reason); }
      return action(caller === undefined ? {} : { signal: caller });
    };
    const exposed: CommandFileDescriptor = {
      ino: retained.ino,
      attr: retained.attr,
      ...(retained.cleanup ? { cleanup: retained.cleanup } : {}),
      getattr: (options = {}) => forward(options, controls => {
        const expected = options.expected;
        return retained.getattr({ ...controls, ...(expected === undefined ? {} : { expected }) });
      }),
      fileInfo: (options = {}) => forward(options, retained.fileInfo),
      ...(retained.probeRead ? { probeRead: (options: FsOptions = {}) => forward(options, retained.probeRead!) } : {}),
      seekEnd: (options = {}) => forward(options, retained.seekEnd),
      read: (offset, size, options = {}) => forward(options, controls => retained.read(offset, size, controls)),
      write: (offset, bytes, options = {}) => forward(options, controls => retained.write(offset, bytes, { ...controls, ...(options.recordEnds === undefined ? {} : { recordEnds: options.recordEnds }) })),
      append: (bytes, options = {}) => forward(options, controls => retained.append(bytes, { ...controls, ...(options.recordEnds === undefined ? {} : { recordEnds: options.recordEnds }) })),
      setattr: (changes, options = {}) => forward(options, controls => retained.setattr(changes, controls)),
      flush: (options = {}) => forward(options, retained.flush),
      fsync: (dataOnly, options = {}) => forward(options, controls => retained.fsync(dataOnly, controls)),
      release: retire,
      acknowledgeReleaseFailure(reason) {
        const acknowledged = retained.acknowledgeReleaseFailure(reason);
        if (acknowledged) closeFailureAcknowledged = true;
        return acknowledged;
      },
    };
    const writer = (preserveReceipt: boolean) => (chunk: Uint8Array, recordEnds?: readonly number[]): Promise<void> => {
      try {
        check();
        if (!accepting) throw new FsError("EBADF", { path, syscall: "write" });
        if (!(chunk instanceof Uint8Array)) throw new TypeError("Byte sinks require Uint8Array chunks");
      } catch (reason) { return Promise.reject(reason); }
      const writing = writes.then(async () => {
        try {
          check();
          for (let offset = 0; offset < chunk.byteLength;) {
            const sliceEnd = Math.min(offset + 4 * 1024 * 1024, chunk.byteLength);
            // Admission needs the complete record even when its physical write
            // is smaller. The descriptor refunds bytes its write did not accept.
            const end = recordEnds?.find(boundary => boundary >= sliceEnd) ?? sliceEnd;
            const bytes = chunk.subarray(offset, end);
            if (++writeSteps % 64 === 0 || bytesSinceYield + bytes.byteLength > 4 * 1024 * 1024) {
              await yieldTurn(signal);
              bytesSinceYield = 0;
            }
            const boundaries = recordEnds?.filter(boundary => boundary > offset && boundary <= end).map(boundary => boundary - offset);
            const receipt = append ? await descriptor!.append(bytes, boundaries?.length ? { recordEnds: boundaries } : {}) : undefined;
            const count = receipt?.count ?? await descriptor!.write(position!, bytes, boundaries?.length ? { recordEnds: boundaries } : {});
            bytesSinceYield += count;
            position = receipt ? receipt.position : position! + BigInt(count);
            if (!count) throw new FsError("EIO", { path, syscall: "write", message: "descriptor write made no progress" });
            offset += count;
            if (offset < chunk.byteLength || !preserveReceipt) check();
          }
        } catch (reason) {
          failure ??= { reason: context.signal.aborted ? context.signal.reason : reason, cancellation: context.signal.aborted };
          abortManagedController(controller, failure.reason);
          check();
        }
      });
      writes = writing.then(() => {}, () => {});
      return writing;
    };
    const abort = (reason: unknown): Promise<void> => {
      if (!completed && !retirementFailure) {
        failure ??= { reason, cancellation: context.signal.aborted };
        abortManagedController(controller, failure.reason);
      }
      return aborting ??= cleanup();
    };
    return {
      descriptor: exposed, signal,
      get position() { return position; },
      enableAppend() {
        check();
        if (!accepting) throw new FsError("EBADF", { path });
        append = true;
      },
      seek(offset, options = {}) {
        return forward(options, controls => {
          const seeking = writes.then(async () => {
            check();
            controls.signal?.throwIfAborted();
            if (offset < 0n) throw new FsError("EINVAL", { path, syscall: "seek" });
            if (!(await retained.fileInfo(controls))?.seekable) throw new FsError("ESPIPE", { path, syscall: "seek" });
            check();
            controls.signal?.throwIfAborted();
            position = offset;
          });
          writes = seeking.then(() => {}, () => {});
          return seeking;
        });
      },
      async writeRecords(chunks) {
        const recordEnds: number[] = [];
        let length = 0;
        for (const chunk of chunks) { length += chunk.byteLength; recordEnds.push(length); }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        await writer(false)(bytes, recordEnds);
      },
      sink: { write: writer(false), [outputFailure]: abort, ownedOutput: { consumerClosed: controller.signal, write: writer(true) } },
      finish() {
        accepting = false;
        finishing ??= (async () => {
          let finishFailure: { reason: unknown } | undefined;
          try {
            await writes;
            check();
            if (!closing) await descriptor!.flush();
          } catch (reason) { finishFailure = { reason }; }
          try { await retire(finishFailure ? { discard: true } : undefined); }
          catch (reason) { finishFailure ??= { reason }; }
          check();
          if (finishFailure) throw finishFailure.reason;
          if (discarded) throw new FsError("EBADF", { path });
          completed = true;
        })();
        return finishing;
      },
      abort,
    };
  } catch (reason) {
    failure ??= { reason, cancellation: context.signal.aborted };
    settleAcquisition();
    await descriptor?.cleanup?.remove().catch(() => {});
    await cleanup().catch(() => {});
    context.signal.throwIfAborted();
    throw failure.reason;
  }
}

/** Atomically replace one regular output, preserving a concurrent destination. */
export async function publishFileOutput(context: FileOutputContext, path: string,
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, signal: AbortSignal = context.signal): Promise<void> {
  const registerCleanup = context.registerCleanup;
  const fs = scopeFuseFileSystem(context.fs, () => {}, signal);
  context.registerCleanup?.(() => fs.destroy());
  let failed = false;
  try {
    if (!fs.publish) throw new FsError("ENOTSUP", { path, syscall: "publish" });
    const parent = await resolveFuseParent(fs, path, { signal });
    let destination: FuseEntry | undefined;
    try { destination = await fs.lookup(parent.ino, parent.name, { signal }); }
    catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
    if (destination && destination.attr.type !== "file") throw new FsError("EINVAL", { path, syscall: "publish" });
    if (destination && destination.attr.revision === undefined) throw new FsError("ENOTSUP", { path, syscall: "publish" });
    const budgeted = (async function* () {
      for await (const bytes of source) {
        await writeFileOutput({ ...(registerCleanup === undefined ? {} : { registerCleanup }), signal }, bytes, async () => {});
        yield bytes;
      }
    })();
    await fs.publish(parent.ino, parent.name, budgeted, { expected: destination?.attr.revision ?? null, ancestors: parent.ancestors,
      ...(destination ? { mode: (destination.attr.mode ?? 0o666) & 0o7777 } : {}), signal });
  } catch (error) { failed = true; throw error; }
  finally { await fs.destroy().catch(error => { if (!failed) throw error; }); }
}

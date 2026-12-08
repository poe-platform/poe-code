import { scopeFuseFileSystem, resolveFuseParent } from "@poe-code/safe-fs/runtime-core";
import type { FuseEntry } from "@poe-code/safe-fs";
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
  finish(): Promise<void>;
  abort(reason: unknown): Promise<void>;
}

export interface FileOutputOpenOptions {
  readonly flag: "w" | "a" | "wx";
  readonly mode?: number;
}

export async function openFileOutput(context: FileOutputContext, path: string, options: FileOutputOpenOptions): Promise<FileOutput> {
  const { flag, mode } = options;
  const { cleanupFailurePrioritySignal, registerCleanup } = context;
  if (flag !== "w" && flag !== "a" && flag !== "wx") throw new TypeError("Invalid descriptor output flag");
  const controller = new AbortController();
  registerManagedAbortSignal(controller.signal);
  if (context.signal.aborted) abortManagedController(controller, context.signal.reason);
  const signal = controller.signal;
  let descriptor: CommandFileDescriptor | undefined;
  let position = 0n;
  let writeSteps = 0;
  let accepting = true;
  let acquiring = true;
  let completed = false;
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
  const retire = (): Promise<void> => {
    accepting = false;
    closing ??= (async () => {
      if (acquiring) {
        acquisition ??= new Promise<void>(resolve => { acquired = resolve; });
        await acquisition;
      }
      await writes;
      try { await descriptor?.release(); }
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
    void retire().catch(() => {});
  };
  const cleanup = async (): Promise<void> => {
    await retire().catch(() => {});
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
    descriptor = await openCommandFile({ fs: context.fs, ...(registerCleanup === undefined || context.outputBudget === "independent" ? {} : { registerCleanup }), signal, descriptorCleanup: "caller", preserveWriteReceipt: true,
      cleanupFailurePrioritySignal: cleanupFailurePrioritySignal ?? context.signal }, path,
      { access: "write", flag, ...(mode === undefined ? {} : { mode }) });
    settleAcquisition();
    check();
    if (!accepting) throw new FsError("EBADF", { path, syscall: "open" });
    const retained = descriptor;
    const exposed: CommandFileDescriptor = {
      ...retained,
      release: retire,
      acknowledgeReleaseFailure(reason) {
        const acknowledged = retained.acknowledgeReleaseFailure(reason);
        if (acknowledged) closeFailureAcknowledged = true;
        return acknowledged;
      },
    };
    const writer = (preserveReceipt: boolean) => (chunk: Uint8Array): Promise<void> => {
      try {
        check();
        if (!accepting) throw new FsError("EBADF", { path, syscall: "write" });
        if (!(chunk instanceof Uint8Array)) throw new TypeError("Byte sinks require Uint8Array chunks");
      } catch (reason) { return Promise.reject(reason); }
      const writing = writes.then(async () => {
        try {
          check();
          for (let offset = 0; offset < chunk.byteLength;) {
            if (++writeSteps % 64 === 0) await yieldTurn(signal);
            const end = Math.min(offset + 64 * 1024, chunk.byteLength);
            const bytes = chunk.subarray(offset, end);
            const count = flag === "a" ? (await descriptor!.append(bytes)).count
              : await descriptor!.write(position, bytes);
            if (flag !== "a") position += BigInt(count);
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
      sink: { write: writer(false), [outputFailure]: abort, ownedOutput: { consumerClosed: controller.signal, write: writer(true) } },
      finish() {
        accepting = false;
        finishing ??= (async () => {
          let finishFailure: { reason: unknown } | undefined;
          try {
            await writes;
            check();
            await descriptor!.flush();
          } catch (reason) { finishFailure = { reason }; }
          try { await retire(); }
          catch (reason) { finishFailure ??= { reason }; }
          check();
          if (finishFailure) throw finishFailure.reason;
          completed = true;
        })();
        return finishing;
      },
      abort,
    };
  } catch (reason) {
    failure ??= { reason, cancellation: context.signal.aborted };
    settleAcquisition();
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

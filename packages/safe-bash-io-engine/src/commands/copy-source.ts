import { FsError, type CommandContext } from "safe-bash-contracts";
import type { FuseEntry, FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
import { openFileOutput, writeFileOutput, type FileOutput } from "safe-bash-contracts/filesystem-output";

import type { prepareCopyBackup } from "./copy-backup.js";

/** The caller retains expected.ino for the duration of the copy. Reads never
 * reopen a path that another writer can rename or replace after inspection. */
export async function copyCheckedSource(context: CommandContext, source: string, target: string,
  expected: FuseEntry, exclusive: boolean, mode?: number, displacement?: Awaited<ReturnType<typeof prepareCopyBackup>>): Promise<void> {
  let reader: FuseFileHandle | undefined;
  let destination: FileOutput | undefined;
  let closing: Promise<void> | undefined;
  let work: Promise<void> | undefined;
  let accepting = true;
  const outputAdmission = new AbortController();
  let acquired!: () => void;
  const acquisitionSettled = new Promise<void>(resolve => { acquired = resolve; });
  const close = (): Promise<void> => {
    accepting = false;
    if (!destination) outputAdmission.abort(new FsError("EBADF", { path: target }));
    return closing ??= (async () => {
      await acquisitionSettled;
      await work?.catch(() => undefined);
      try { await destination?.abort(new FsError("EBADF", { path: target })); }
      finally { if (reader !== undefined) await context.fs.release(expected.ino, reader); }
    })();
  };
  const check = (): void => {
    context.signal.throwIfAborted();
    if (!accepting) throw new FsError("EBADF", { path: source });
  };
  let failure: { reason: unknown } | undefined;
  context.registerCleanup?.(close);
  try {
    check();
    reader = await context.fs.open(expected.ino, { access: "read", signal: context.signal,
      ...(expected.attr.type === "character" ? { special: "character" as const } : {}),
    });
    acquired();
    check();
    work = (async () => {
      const retained = await context.fs.getattr(expected.ino, reader, { signal: context.signal });
      check();
      const maximum = context.inputBudget?.maxBytes ?? Infinity;
      if (maximum !== Infinity && retained.size > BigInt(maximum)) {
        context.inputBudget?.check(Number(retained.size));
        throw new FsError("EFBIG", { path: source, message: "copy source exceeds input budget" });
      }
      async function* chunks() {
        let position = 0n;
        while (true) {
          const chunk = await context.fs.read(expected.ino, reader!, position, 65536, { signal: context.signal });
          check();
          if (!(chunk instanceof Uint8Array) || chunk.byteLength > 65536) throw new FsError("EIO", { path: source });
          if (!chunk.byteLength) {
            if (position !== retained.size) throw new FsError("EBUSY", { path: source, message: "copy source size changed" });
            break;
          }
          if (BigInt(chunk.byteLength) > retained.size - position) throw new FsError("EBUSY", { path: source, message: "copy source size changed" });
          position += BigInt(chunk.byteLength);
          if (maximum !== Infinity && position > BigInt(maximum)) throw new FsError("EFBIG", { path: source, message: "copy source exceeds input budget" });
          // The read operation has a bounded numeric allocation; only its cumulative
          // admission counter crosses from the exact file offset to the byte ledger.
          context.inputBudget?.check(Number(position));
          yield chunk;
          check();
        }
      }
      if (displacement) {
        if (!context.fs.publish) throw new FsError("ENOTSUP", { path: target });
        const signal = AbortSignal.any([context.signal, outputAdmission.signal]);
        async function* staged() {
          for await (const chunk of chunks()) {
            const admitted: Uint8Array[] = [];
            await writeFileOutput(context, chunk, async bytes => { admitted.push(bytes); });
            yield* admitted;
          }
        }
        const entry = await context.fs.publish(displacement.parent, displacement.name, staged(), {
          ...displacement.options, ...(mode === undefined ? {} : { mode }), signal,
        });
        await context.fs.forget(entry.ino, 1);
        return;
      }
      destination = await openFileOutput({ ...context, signal: AbortSignal.any([context.signal, outputAdmission.signal]),
        cleanupFailurePrioritySignal: context.signal,
      }, target, {
        flag: exclusive ? "wx" : "w", ...(mode === undefined ? {} : { mode }),
      });
      check();
      for await (const chunk of chunks()) await destination.sink.write(chunk);
      await destination.finish();
    })();
    await work;
  } catch (reason) { failure = { reason: context.signal.aborted ? context.signal.reason : reason }; }
  acquired();
  try { await close(); }
  catch (error) { if (!failure) throw error; closing = Promise.resolve(); }
  if (failure) throw failure.reason;
}

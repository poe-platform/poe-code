import { FsError, openFuseFile } from "@poe-code/safe-fs/runtime-core";

// Native execution is suspended while this dedicated ZIP reader belongs to JS.
// Nested children receive the device view over this manager, never the raw view.
export async function createZipDescriptor(fs, fd, initialPosition, signal, maxDescriptorReadBytes = Infinity, maxDescriptorOperations = Infinity, maxAdmittedHandles = Infinity) {
  if (initialPosition < 0n || initialPosition > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL");
  const file = await openFuseFile(fs, `/dev/fd/${fd}`, { flag:"r", signal });
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, controller.signal]);
  let position = initialPosition, accepting = true, turn = Promise.resolve(), closing;
  const leases = new Set();
  const handles = { async acquire(number, rights, caller) {
    caller.throwIfAborted();
    lifetime.throwIfAborted();
    if (!accepting || number !== fd || rights.some(right => !["read", "seek", "stat"].includes(right))) throw new FsError("EBADF");
    if (leases.size >= maxAdmittedHandles) throw new FsError("EMFILE");
    let closed = false, closing;
    const pending = new Set();
    const check = signal => { signal.throwIfAborted(); lifetime.throwIfAborted(); if (closed) throw new FsError("EBADF"); };
    const run = (signal, action) => {
      try {
        check(signal);
        if (pending.size >= maxDescriptorOperations) throw new FsError("EAGAIN");
      } catch (error) { return Promise.reject(error); }
      const combined = AbortSignal.any([lifetime, signal]);
      const operation = turn.then(() => { check(combined); return action(combined); });
      turn = operation.then(() => {}, () => {});
      pending.add(operation);
      return operation.finally(() => pending.delete(operation));
    };
    const close = () => {
      closed = true;
      return closing ??= Promise.allSettled([...pending]).then(() => { leases.delete(close); });
    };
    leases.add(close);
    return { identity:file.ino, get position() { return Number(position); }, close,
      ...(rights.includes("read") ? { read(count, signal) { return run(signal, async combined => {
        if (!Number.isSafeInteger(count) || count < 0 || count > maxDescriptorReadBytes) throw new FsError("EINVAL");
        const bytes = await fs.read(file.ino, file.fh, position, count, { signal:combined });
        check(combined);
        if (!(bytes instanceof Uint8Array) || bytes.length > count) throw new FsError("EIO");
        position += BigInt(bytes.length);
        return { done:!bytes.length, value:bytes };
      }); } } : {}),
      ...(rights.includes("seek") ? { seek(offset, signal) { return run(signal, () => {
        if (!Number.isSafeInteger(offset) || offset < 0) throw new FsError("EINVAL");
        position = BigInt(offset);
      }); } } : {}),
      ...(rights.includes("stat") ? {
        stat(signal, expected) { return run(signal, combined => fs.getattr(file.ino, file.fh, { signal:combined, ...(expected === undefined ? {} : { expected }) })); },
        fileInfo(signal) { return run(signal, combined => fs.fileInfo?.(file.ino, file.fh, { signal:combined })); },
        seekEnd(signal) { return run(signal, combined => {
          if (!fs.seekEnd) throw new FsError("ENOTSUP");
          return fs.seekEnd(file.ino, file.fh, { signal:combined });
        }); },
      } : {}),
    };
  } };
  return { handles, get position() { return position; }, close() {
    if (!closing) {
      accepting = false;
      controller.abort(new FsError("EBADF"));
      closing = (async () => {
        await Promise.all([...leases].map(close => close()));
        await turn;
        await file.release();
      })();
    }
    return closing;
  } };
}

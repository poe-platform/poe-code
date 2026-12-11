/** Test adapter: only tiny namespace receipts stay in the memory FUSE core. Payload
 * pages live in the injected R2 bucket, with deterministic keys and no resident
 * page index. Scratch files use native anonymous inode/handle acquisitions. */
export function createR2PagedFixture(namespace, bucket) {
  const pageBytes = 16384;
  const events = {opened: 0, closed: 0, reads: 0, writes: 0, largestTransfer: 0, peakHandles: 0};
  const retained = new Map();
  function check(value, message) {if (!value) throw new Error(message);}
  const fs = new Proxy(namespace, {get(target, key) {
    // Namespace snapshots cannot read payload pages owned by this adapter.
    if (key === "openReadRange" || key === "openSnapshot") return undefined;
    if (key === "readFile" || key === "writeFile" || key === "readStream")
      return () => {throw new Error("Payload must use retained native files");};
    if (key === "createAnonymous") return async (parent, mode, options) => {
      check(new TextDecoder().decode((await target.getpath(parent, options)).bytes()) === "/spill", "Unexpected scratch acquisition");
      const receipt = await target.createAnonymous(parent, mode, options);
      const prefix = crypto.randomUUID() + "/";
      events.opened++;
      events.peakHandles = Math.max(events.peakHandles, events.opened - events.closed);
      let size = 0n, closing;
      const checkOpen = (fh, options) => {
        options?.signal?.throwIfAborted();
        check(fh === receipt.fh && !closing, "Descriptor is closed or foreign");
      };
      const readPage = async index => {
        const object = await bucket.get(prefix + index);
        if (!object) return new Uint8Array(pageBytes);
        const bytes = new Uint8Array(await object.arrayBuffer());
        check(bytes.length === pageBytes, "Invalid remote page");
        events.reads++;
        events.largestTransfer = Math.max(events.largestTransfer, bytes.length);
        return bytes;
      };
      retained.set(receipt.ino, {
        async getattr(fh, options) {
          checkOpen(fh ?? receipt.fh, options);
          return {...await target.getattr(receipt.ino, fh, options), size};
        },
        async seekEnd(fh, options) {checkOpen(fh, options); return size;},
        async read(fh, position, length, options) {
          checkOpen(fh, options);
          check(typeof position === "bigint" && position >= 0n, "Expected positioned read");
          check(Number.isSafeInteger(length) && length >= 0, "Invalid read length");
          const offset = Number(position % BigInt(pageBytes));
          const available = position < size ? size - position : 0n;
          const requested = BigInt(Math.min(length, pageBytes - offset));
          const count = Number(available < requested ? available : requested);
          if (!count) return new Uint8Array();
          const bytes = await readPage(position / BigInt(pageBytes));
          checkOpen(fh, options);
          return bytes.subarray(offset, offset + count);
        },
        async write(fh, position, buffer, options) {
          checkOpen(fh, options);
          check(typeof position === "bigint" && position >= 0n, "Expected positioned write");
          const stat = await target.getattr(receipt.ino, receipt.fh);
          check(stat.nlink === 0n && stat.size === 0n, "Scratch must be anonymous and retain no payload in memory");
          const offset = Number(position % BigInt(pageBytes));
          const count = Math.min(buffer.length, pageBytes - offset);
          if (!count) return 0;
          const index = position / BigInt(pageBytes);
          const bytes = count === pageBytes ? buffer : await readPage(index);
          if (count !== pageBytes) bytes.set(buffer.subarray(0, count), offset);
          await bucket.put(prefix + index, bytes);
          events.writes++;
          events.largestTransfer = Math.max(events.largestTransfer, bytes.length);
          const end = position + BigInt(count);
          if (end > size) size = end;
          checkOpen(fh, options);
          return count;
        },
        release(fh) {
          check(fh === receipt.fh, "Foreign descriptor");
          return closing ??= (async () => {
            try {
              // Repeat a bounded first-page listing: no growing key collection
              // and no cursor invalidation while deleting objects.
              for (;;) {
                const page = await bucket.list({prefix, limit: 100});
                if (!page.objects.length) break;
                await bucket.delete(page.objects.map(object => object.key));
              }
            } finally {
              try {await target.release(receipt.ino, receipt.fh);}
              finally {retained.delete(receipt.ino); events.closed++;}
            }
          })();
        }
      });
      return receipt;
    };
    if (["getattr", "seekEnd", "read", "write", "release"].includes(key)) return (ino, ...args) => {
      const file = retained.get(ino);
      return file ? file[key](...args) : target[key](ino, ...args);
    };
    if (key === "setattr") return (ino, ...args) => {
      check(!retained.has(ino), "Unexpected scratch attribute mutation");
      return target.setattr(ino, ...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  return {fs, events};
}

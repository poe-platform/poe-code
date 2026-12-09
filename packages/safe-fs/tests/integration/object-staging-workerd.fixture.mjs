import { createStagingStore } from './object-staging-store.mjs';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function createR2StagingFixture(bucket, { chunkBytes, delayed, spill }) {
  const prefix = `${crypto.randomUUID()}/`;
  const events = { acquired: 0, released: 0, created: 0, closed: 0, publications: 0,
    stageWriteBytes: 0, stageReadBytes: 0, publishedBytes: 0, largestChunk: 0,
    activeWrites: 0, peakWrites: 0 };
  let generation = 0;
  async function pause(options) {
    options?.signal?.throwIfAborted();
    if (delayed) await new Promise(resolve => setTimeout(resolve, 1));
    options?.signal?.throwIfAborted();
  }
  async function* keys(selectedPrefix) {
    let cursor;
    do {
      const page = await bucket.list({ prefix: selectedPrefix, limit: 100, ...(cursor ? { cursor } : {}) });
      for (const object of page.objects) yield object.key;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  const { store, files } = createStagingStore({ events, chunkBytes,
    async openPayload(file) {
      return {
        async read(position, count, options) {
          await pause(options);
          check(count <= chunkBytes, 'invalid immutable read');
          if (!count) return new Uint8Array();
          const object = await bucket.get(file.key, { range: { offset: Number(position), length: count } });
          const bytes = new Uint8Array(await object.arrayBuffer());
          check(bytes.length === count, 'short immutable read');
          options?.signal?.throwIfAborted();
          return bytes;
        },
        async close() {},
      };
    },
    async upload(source, options) {
      await pause(options);
      const revision = String(++generation);
      const key = `${prefix}version-${revision}`;
      const stream = new globalThis.FixedLengthStream(Number(options.size));
      const writer = stream.writable.getWriter();
      const upload = bucket.put(key, stream.readable).catch(async error => {
        await writer.abort(error);
        throw error;
      });
      const pump = (async () => {
        let size = 0;
        try {
          for await (const chunk of source) {
            await pause(options);
            check(chunk.length <= chunkBytes, 'oversized publication chunk');
            events.largestChunk = Math.max(events.largestChunk, chunk.length);
            await writer.write(chunk);
            size += chunk.length;
          }
          check(BigInt(size) === options.size, 'incomplete publication');
          await writer.close();
        } catch (error) { await writer.abort(error); throw error; }
      })();
      const outcomes = await Promise.allSettled([upload, pump]);
      for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
      options.signal?.throwIfAborted();
      return { key, size: options.size };
    },
  });
  if (spill) store.createStaging = async (ino, fh, options) => {
    await pause(options);
    await store.getattr(ino, fh, options);
    check(options.chunkBytes === chunkBytes, 'wrong page configuration');
    const stagePrefix = `${prefix}stage-${++events.created}/`;
    let closing;
    let revision = 0;
    let pages = new Map();
    return {
      async readPage(index, forwarded) {
        await pause(forwarded);
        check(!closing, 'stage closed');
        const key = pages.get(index);
        if (!key) return undefined;
        const object = await bucket.get(key);
        if (!object) return undefined;
        const bytes = new Uint8Array(await object.arrayBuffer());
        check(bytes.length === chunkBytes, 'wrong stored page length');
        events.stageReadBytes += bytes.length;
        forwarded?.signal?.throwIfAborted();
        return bytes;
      },
      async writePage(index, bytes, forwarded) {
        check(!closing && bytes.length === chunkBytes, 'invalid spill write');
        events.activeWrites++;
        events.peakWrites = Math.max(events.peakWrites, events.activeWrites);
        try {
          await pause(forwarded);
          const key = `${stagePrefix}${index}-${++revision}`;
          await bucket.put(key, bytes);
          events.stageWriteBytes += bytes.length;
          forwarded?.signal?.throwIfAborted();
          pages.set(index, key);
        } finally { events.activeWrites--; }
      },
      async truncate(size, forwarded) {
        await pause(forwarded);
        check(!closing, 'stage closed');
        const next = new Map(pages);
        for (const [index, key] of pages) {
          forwarded?.signal?.throwIfAborted();
          if (index * BigInt(chunkBytes) >= size) next.delete(index);
          else if ((index + 1n) * BigInt(chunkBytes) > size) {
            const object = await bucket.get(key);
            const bytes = new Uint8Array(await object.arrayBuffer());
            bytes.fill(0, Number(size % BigInt(chunkBytes)));
            const replacement = `${stagePrefix}${index}-${++revision}`;
            await bucket.put(replacement, bytes);
            next.set(index, replacement);
          }
        }
        forwarded?.signal?.throwIfAborted();
        pages = next;
      },
      close() {
        return closing ??= (async () => {
          let batch = [];
          for await (const key of keys(stagePrefix)) {
            batch.push(key);
            if (batch.length === 100) {
              await bucket.delete(batch);
              batch = [];
            }
          }
          if (batch.length) await bucket.delete(batch);
          events.closed++;
        })();
      },
    };
  };
  return { store, events, files, async dispose() {
    await store.destroy();
    check(events.acquired === events.released, 'version lease leak');
    check(events.created === events.closed, 'stage lifetime leak');
    for await (const key of keys(prefix)) {
      check(!key.slice(prefix.length).startsWith('stage-'), 'private R2 page leak');
      await bucket.delete(key);
    }
    check((await bucket.list({ prefix })).objects.length === 0, 'fixture cleanup incomplete');
  } };
}

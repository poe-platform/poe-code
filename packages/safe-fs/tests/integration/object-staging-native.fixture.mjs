import assert from 'node:assert/strict';
import { open, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStagingStore } from './object-staging-store.mjs';

export function createDiskStagingFixture(root, { chunkBytes, delayed, spill }) {
  const events = { acquired: 0, released: 0, created: 0, closed: 0, publications: 0,
    publishedBytes: 0, stageWriteBytes: 0, stageReadBytes: 0, activeWrites: 0,
    peakWrites: 0, largestChunk: 0, largestRead: 0 };
  let generation = 0;
  async function pause(options) {
    options?.signal?.throwIfAborted();
    if (delayed) await new Promise(resolve => setTimeout(resolve, 1));
    options?.signal?.throwIfAborted();
  }
  const { store, files } = createStagingStore({ events, chunkBytes,
    async openPayload(file) {
      const handle = await open(file.diskPath, 'r');
      return {
        async read(position, count, options) {
          await pause(options);
          assert.ok(count <= chunkBytes);
          events.largestRead = Math.max(events.largestRead, count);
          const bytes = new Uint8Array(count);
          let offset = 0;
          while (offset < count) {
            const result = await handle.read(bytes, offset, count - offset, Number(position) + offset);
            assert.ok(result.bytesRead > 0);
            offset += result.bytesRead;
          }
          options?.signal?.throwIfAborted();
          return bytes;
        },
        close: () => handle.close(),
      };
    },
    async upload(source, options) {
      await pause(options);
      const diskPath = join(root, `version-${++generation}`);
      const handle = await open(diskPath, 'wx');
      let size = 0;
      try {
        for await (const chunk of source) {
          await pause(options);
          assert.ok(chunk.length <= chunkBytes);
          events.largestChunk = Math.max(events.largestChunk, chunk.length);
          let offset = 0;
          while (offset < chunk.length) {
            const result = await handle.write(chunk, offset, chunk.length - offset, size + offset);
            assert.ok(result.bytesWritten > 0);
            offset += result.bytesWritten;
          }
          size += chunk.length;
        }
      } finally { await handle.close(); }
      assert.equal(BigInt(size), options.size);
      options.signal?.throwIfAborted();
      return { diskPath, size: options.size };
    },
  });
  if (spill) store.createStaging = async (ino, fh, options) => {
    await pause(options);
    await store.getattr(ino, fh, options);
    assert.equal(options.chunkBytes, chunkBytes);
    const directory = join(root, `stage-${++events.created}`);
    await mkdir(directory);
    let pages = new Map(), revision = 0, closing;
    return {
      async readPage(index, forwarded) {
        await pause(forwarded);
        assert.equal(closing, undefined);
        const path = pages.get(index);
        if (!path) return undefined;
        const bytes = await readFile(path);
        assert.equal(bytes.length, chunkBytes);
        events.stageReadBytes += bytes.length;
        forwarded?.signal?.throwIfAborted();
        return bytes;
      },
      async writePage(index, bytes, forwarded) {
        assert.equal(closing, undefined);
        assert.equal(bytes.length, chunkBytes);
        events.activeWrites++;
        events.peakWrites = Math.max(events.peakWrites, events.activeWrites);
        try {
          await pause(forwarded);
          const path = join(directory, `${index}-${++revision}`);
          await writeFile(path, bytes, { signal: forwarded?.signal });
          forwarded?.signal?.throwIfAborted();
          pages.set(index, path);
          events.stageWriteBytes += bytes.length;
        } finally { events.activeWrites--; }
      },
      async truncate(size, forwarded) {
        await pause(forwarded);
        assert.equal(closing, undefined);
        const next = new Map(pages);
        for (const [index, path] of pages) {
          if (index * BigInt(chunkBytes) >= size) next.delete(index);
          else if ((index + 1n) * BigInt(chunkBytes) > size) {
            const bytes = await readFile(path);
            bytes.fill(0, Number(size % BigInt(chunkBytes)));
            const replacement = join(directory, `${index}-${++revision}`);
            await writeFile(replacement, bytes, { signal: forwarded?.signal });
            next.set(index, replacement);
          }
        }
        forwarded?.signal?.throwIfAborted();
        pages = next;
      },
      close() {
        return closing ??= (async () => {
          await rm(directory, { recursive: true });
          events.closed++;
        })();
      },
    };
  };
  return { store, events, files, async dispose() {
    await store.destroy();
    assert.equal(events.acquired, events.released);
    assert.equal(events.created, events.closed);
  } };
}

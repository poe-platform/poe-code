import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';

// One process-local namespace owns both inode lifetime and immutable payload
// generations. Disk/R2 supply storage, not a second path-to-object authority.
// This fixture qualifies streamed payloads, not distributed namespace CAS.
export function createStagingStore({ events, upload, openPayload, chunkBytes }) {
  const memory = createMemoryFuseFileSystem();
  const files = new WeakMap();
  const revisions = new WeakMap();
  const pins = new Map();
  let queue = Promise.resolve();
  const atomic = action => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };
  function describe(ino, attr) {
    attr = { ...attr, atomicPublication: false, preserveIdentityPublication: false };
    if (attr.type !== 'file') return attr;
    const file = files.get(ino);
    if (!revisions.has(ino)) revisions.set(ino, attr.revision);
    return { ...attr, size: file?.size ?? attr.size, revision: revisions.get(ino) };
  }
  async function lease(ino, fh, options) {
    const stat = describe(ino, await memory.getattr(ino, fh, options));
    const file = files.get(ino);
    const reader = file && await openPayload(file);
    events.acquired++;
    let closed = false;
    return { stat, publicationToken: String(events.acquired),
      async read(offset, count, controls) {
        controls?.signal?.throwIfAborted();
        if (closed) throw new FsError('EBADF');
        if (!reader) return new Uint8Array();
        const available = offset < stat.size ? Number(stat.size - offset) : 0;
        return reader.read(offset, Math.min(count, available), controls);
      },
      async close() {
        if (closed) return;
        closed = true;
        try { await reader?.close(); } finally { events.released++; }
      },
    };
  }
  /** @type {import('../../src/fs/object-publication/fuse.js').ObjectPublicationStore} */
  const store = { ...memory,
    acquireVersion: (ino, fh, options) => atomic(() => lease(ino, fh, options)),
  };
  for (const [name, method] of Object.entries(memory)) if (typeof method === 'function') {
    store[name] = (...args) => atomic(async () => {
      const result = await method.apply(memory, args);
      if (name === 'getattr') return describe(args[0], result);
      if (result && typeof result === 'object' && 'ino' in result && 'attr' in result) {
        if (result.creation === 'truncated') { files.delete(result.ino); revisions.delete(result.ino); }
        return { ...result, attr: describe(result.ino, result.attr) };
      }
      return result;
    });
  }
  // Payload writes use publishVersion. Do not advertise memory-only mutation or
  // durability operations that would silently bypass physical object storage.
  for (const name of ['write', 'append', 'publish', 'publishSymlink', 'fsync']) delete store[name];
  store.setattr = (ino, changes, fh, options = {}) => atomic(async () => {
    if (changes.size !== undefined) throw new FsError('ENOTSUP');
    const before = describe(ino, await memory.getattr(ino, fh, options));
    if (options.expected !== undefined && options.expected !== before.revision) throw new FsError('EAGAIN');
    const result = await memory.setattr(ino, changes, fh, { ...options, expected: undefined });
    revisions.set(ino, result.revision);
    return describe(ino, result);
  });
  store.read = (ino, fh, offset, count, options) => atomic(async () => {
    // Validate native access and handle ownership without reading a fake payload.
    await memory.read(ino, fh, offset, count, options);
    const version = await lease(ino, fh, options);
    try { return await version.read(offset, Math.min(count, chunkBytes), options); } finally { await version.close(); }
  });
  store.seekEnd = (ino, fh, options) => atomic(async () => {
    await memory.seekEnd(ino, fh, options);
    return describe(ino, await memory.getattr(ino, fh, options)).size;
  });
  store.destroy = () => atomic(async () => {
    const results = await Promise.allSettled([...pins].map(([ino, fh]) => memory.release(ino, fh)));
    pins.clear();
    await memory.destroy();
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  });
  store.publishVersion = async (ino, fh, expected, source, options) => {
    // Upload outside the namespace lock; a competing writer must still win or
    // lose at one commit point. Open the immutable lease before that point.
    const file = await upload(source, options);
    const reader = await openPayload(file);
    let committed = false;
    try {
      return await atomic(async () => {
        options.signal?.throwIfAborted();
        const attr = await memory.getattr(ino, fh, options);
        if (describe(ino, attr).revision !== expected) throw new FsError('EAGAIN');
        // Keep the native token alive while this namespace owns external
        // generations; a later lookup must not create an unassociated token.
        if (!pins.has(ino)) pins.set(ino, await memory.open(ino));
        const updated = await memory.setattr(ino, { mode: options.mode }, fh, options);
        const revision = {};
        files.set(ino, file); revisions.set(ino, revision);
        const stat = describe(ino, updated);
        events.publications++; events.publishedBytes += Number(file.size); events.acquired++;
        committed = true;
        let closed = false;
        return { stat, publicationToken: String(events.acquired),
          async read(offset, count, controls) {
            controls?.signal?.throwIfAborted();
            if (closed) throw new FsError('EBADF');
            return reader.read(offset, Math.min(count, offset < stat.size ? Number(stat.size - offset) : 0), controls);
          },
          async close() {
            if (closed) return;
            closed = true;
            try { await reader.close(); } finally { events.released++; }
          },
        };
      });
    } finally { if (!committed) await reader.close(); }
  };
  return { store, files };
}

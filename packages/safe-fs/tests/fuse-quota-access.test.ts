import { expect, test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

test.each(['memory', 'quota'])('quota access admits logical creation and append sizes over %s', async provider => {
  const memory = createMemoryFuseFileSystem();
  const backing = provider === 'quota' ? createQuotaFuseFileSystem(memory, { maxBytes: 100 }) : memory;
  const quota = createQuotaFuseFileSystem(backing, { maxBytes: 9, maxFileBytes: 7 });
  const bridge = createNodeFsBridge(quota);
  await bridge.writeFile('/f', 'initial');
  const entry = await quota.lookup(quota.root, new TextEncoder().encode('f'));
  try {
    await expect(quota.access(quota.root, 2, { appendBytes: 3n })).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(quota.access(quota.root, 2, { appendBytes: 8n })).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(quota.access(entry.ino, 2, { appendBytes: 1n })).rejects.toMatchObject({ code: 'EFBIG' });
    await quota.access(quota.root, 2, { appendBytes: 2n });
    await quota.access(entry.ino, 2, { appendBytes: 0n });
    await quota.access(entry.ino, 4, { appendBytes: 100n });
    // Admission is read-only and does not reserve capacity.
    await bridge.writeFile('/g', 'xx');
    await expect(quota.access(quota.root, 2, { appendBytes: 1n })).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await bridge.readFile('/f', 'utf8')).toBe('initial');
  } finally {
    await quota.forget(entry.ino, 1);
    await quota.destroy();
    if (backing !== memory) await backing.destroy();
    await memory.destroy();
  }
});

test('quota append admission includes the existing file in total usage', async () => {
  const memory = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem(memory, { maxBytes: 7 });
  const bridge = createNodeFsBridge(quota);
  await bridge.writeFile('/f', 'initial');
  const entry = await quota.lookup(quota.root, new TextEncoder().encode('f'));
  try {
    await expect(quota.access(entry.ino, 2, { appendBytes: 1n })).rejects.toMatchObject({ code: 'ENOSPC' });
    await quota.access(entry.ino, 2, { appendBytes: 0n });
    expect(await bridge.readFile('/f', 'utf8')).toBe('initial');
  } finally {
    await quota.forget(entry.ino, 1);
    await quota.destroy(); await memory.destroy();
  }
});

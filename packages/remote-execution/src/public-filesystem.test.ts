import assert from 'node:assert/strict';
import { it } from 'vitest';
import { createMemoryFuseFileSystem, FsError, readFuseFile, removeFusePath, writeFuseFile } from '@poe-platform/safe-fs/core';
import { createJobBinding } from './index.js';

it('shares public filesystem errors and retains caller-owned inodes across replacement', async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = (value: string) => Array.from(new TextEncoder().encode(value));
  const invocation = { sessionId: 's', epoch: 'e', buildId: 'b', sourceAuthorityId: 'a', bindingId: 'i', materializationId: 'm', manifestId: 'f', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/'), originalArgv: [] };
  const credential = {};
  let releases = 0;
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; await release(...args); };
  try {
    await writeFuseFile(fs, '/input', Uint8Array.of(1, 2));
    const job = createJobBinding({ ...invocation, fs, credential, maxCallbacks: 8, maxHandles: 1,
      prepare: async input => ({ ...input, state: 'ready', entries: [{ state: 'applied' }], readiness: [{ kind: 'required', identity: 'tree', state: 'complete' }] }),
      async run(run) {
        const common = { sessionId: 's', epoch: 'e', jobId: run.jobId, fileId: 'f', stage: 'read' };
        await assert.rejects(
          run.access(credential, { ...common, callbackId: 'invalid', operation: 'read', handle: 'missing', position: '0', maxBytes: 1 }),
          error => error instanceof FsError && error.constructor === FsError && error.code === 'EBADF',
          'Job callback errors must use the public SafeFS constructor',
        );
        const opened = await run.access(credential, { ...common, callbackId: 'open', operation: 'open', path: bytes('/input') });
        assert.ok(opened && typeof opened === 'object' && 'handle' in opened && typeof opened.handle === 'string');
        await removeFusePath(fs, '/input');
        await writeFuseFile(fs, '/input', Uint8Array.of(9));
        releases = 0;
        assert.deepEqual(await run.access(credential, { ...common, callbackId: 'read', operation: 'read', handle: opened.handle, position: '0', maxBytes: 2 }), Uint8Array.of(1, 2));
        return { exitCode: 0 };
      },
    });
    await job.execute(invocation, new AbortController().signal);
    assert.equal(releases, 1, 'Job cleanup must release its retained handle exactly once');
    assert.deepEqual(await readFuseFile(fs, '/input'), Uint8Array.of(9), 'Job cleanup must preserve the caller filesystem');
  } finally {
    await fs.destroy();
  }
});

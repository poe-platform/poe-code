import { expect, it, vi } from 'vitest';
import { createReadOnlyFuseFileSystem } from '@poe-platform/safe-fs/fs/readonly';
import { fileSystem } from '../testing/filesystem.js';
import { createJobBinding } from './job-binding.js';

const bytes = (text: string) => Array.from(new TextEncoder().encode(text));
const invocation = { sessionId: 's', epoch: 'e', buildId: 'build', sourceAuthorityId: 'source', bindingId: 'grant', materializationId: 'm', manifestId: 'manifest', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/work'), originalArgv: [] };

it.each([false, true])('observes native read-only policy without opening a file (create=%s)', async create => {
  const backing = await fileSystem();
  const fs = createReadOnlyFuseFileSystem(backing);
  const credential = {};
  const open = vi.spyOn(fs, 'open');
  const mutate = vi.spyOn(fs, 'create');
  const runtime = createJobBinding({ ...invocation, credential, fs, maxHandles: 1, maxCallbacks: 1,
    prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
    run: async input => {
      expect(await input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: 'policy', fileId: 'file', stage: 'native-policy', operation: 'capabilities', path: bytes(create ? 'out' : 'file'), create }))
        .toMatchObject({ read: true, readOnly: true, write: false, append: false, streamingWrite: false, streamingAppend: false, descriptorWriteStream: false, exclusiveCreate: false, truncate: false, retainedResize: false, mkdir: false, remove: false, removeDirectory: false, rename: false, symlinks: false, hardlinks: false, randomAccessWrite: false });
      return { exitCode: 0 };
    },
  });
  try { await runtime.execute(invocation, new AbortController().signal); }
  finally { await fs.destroy(); }
  expect(open).not.toHaveBeenCalled();
  expect(mutate).not.toHaveBeenCalled();
});

it.each([false, true])('refuses capability queries with a missing native target or parent (create=%s)', async create => {
  const fs = await fileSystem();
  const credential = {};
  const open = vi.spyOn(fs, 'open');
  const runtime = createJobBinding({ ...invocation, credential, fs, maxHandles: 1, maxCallbacks: 1,
    prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
    run: async input => {
      await expect(input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: 'policy', fileId: 'file', stage: 'native-policy', operation: 'capabilities', path: bytes(create ? 'missing/out' : 'missing'), create }))
        .rejects.toMatchObject({ code: 'ENOENT' });
      return { exitCode: 0 };
    },
  });
  await runtime.execute(invocation, new AbortController().signal);
  expect(open).not.toHaveBeenCalled();
});

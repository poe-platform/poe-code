import { expect, it, vi } from 'vitest';
import { createReadOnlyFuseFileSystem } from '@poe-platform/safe-fs/fs/readonly';
import { mkdirFusePath, statFusePath, symlinkFusePath } from '@poe-platform/safe-fs/runtime-core';
import { fileSystem } from '../testing/filesystem.js';
import { createJobBinding } from './job-binding.js';

const bytes = (text: string) => Array.from(new TextEncoder().encode(text));
const invocation = { sessionId: 's', epoch: 'e', buildId: 'build', sourceAuthorityId: 'source', bindingId: 'grant', materializationId: 'm', manifestId: 'manifest', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/work'), originalArgv: [] };

it.each(['empty', 'nonempty', 'symlink', 'readonly'] as const)('delegates directory removal policy to the native backend (%s)', async profile => {
 const credential = {};
 const backing = await fileSystem({ '/work/nonempty/file': new Uint8Array() });
 await mkdirFusePath(backing, '/work/empty');
 await symlinkFusePath(backing, 'empty', '/work/symlink');
 const fs = profile === 'readonly' ? createReadOnlyFuseFileSystem(backing) : backing;
 const rmdir = vi.spyOn(fs, 'rmdir');
 const operand = profile === 'readonly' ? 'empty' : profile;
 const runtime = createJobBinding({ ...invocation, credential, fs, maxHandles: 1, maxCallbacks: 1,
  prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
  run: async input => {
   const request = { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: 'remove', fileId: 'directory', stage: 'native-rmdir', operation: 'rmdir' as const, path: bytes(operand) };
   const result = input.access(credential, request);
   if (profile === 'empty') await expect(result).resolves.toBeUndefined();
   else await expect(result).rejects.toMatchObject({ code: profile === 'readonly' ? 'EROFS' : profile === 'symlink' ? 'ENOTDIR' : 'ENOTEMPTY' });
   if (profile === 'empty') await expect(input.access(credential, request)).resolves.toBeUndefined();
   return { exitCode: 0 };
  },
 });
 try {
  await runtime.execute(invocation, new AbortController().signal);
  expect(rmdir).toHaveBeenCalledOnce();
  if (profile !== 'empty') expect((await statFusePath(backing, `/work/${operand}`, { followFinal: false })).type).toBe(profile === 'symlink' ? 'symlink' : 'directory');
 } finally { if (fs !== backing) await fs.destroy(); }
});

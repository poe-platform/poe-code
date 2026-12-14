import { expect, it, vi } from 'vitest';
import { FsError } from '@poe-platform/safe-fs/contracts/errors';
import { removeFusePath, symlinkFusePath } from '@poe-platform/safe-fs/runtime-core';
import { fileSystem } from '../testing/filesystem.js';
import { createJobBinding, type JobFileRequest } from './job-binding.js';

const bytes = (value: string) => Array.from(new TextEncoder().encode(value));
const invocation = { sessionId: 's', epoch: 'e', buildId: 'build', sourceAuthorityId: 'source', bindingId: 'grant', materializationId: 'm', manifestId: 'manifest', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/work'), originalArgv: [bytes('native')] };

it('checks native permissions and resolves live symlinks at each canonical access, preserving backend errors', async () => {
 const credential = {};
 const fs = await fileSystem({ '/work/file': new Uint8Array(), '/shared/first': new Uint8Array(), '/shared/\ufefflive/playlist': new Uint8Array() });
 await symlinkFusePath(fs, '/shared/first', '/work/link');
 const denied = new FsError('EROFS', { syscall: 'access' });
 const originalAccess = fs.access.bind(fs);
 const access = vi.spyOn(fs, 'access').mockImplementation(async (ino, mask, options) => {
  if (mask === 2) throw denied;
  return originalAccess(ino, mask, options);
 });
 const open = vi.spyOn(fs, 'open');
 const runtime = createJobBinding({ ...invocation, credential, fs,
  maxHandles: 1, maxCallbacks: 6,
  prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
  run: async input => {
   expect(access).not.toHaveBeenCalled();
   let sequence = 0;
   const call = (operation: object) => input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: String(++sequence), fileId: 'link', stage: 'native-permission', ...operation } as JobFileRequest);
   await expect(call({ operation: 'path-access', path: bytes('link'), mode: 4 })).resolves.toBeUndefined();
   await expect(call({ operation: 'path-access', path: bytes('link'), mode: 2 })).rejects.toBe(denied);
   expect(await call({ operation: 'realpath', path: bytes('link') })).toEqual(bytes('/shared/first'));
   await removeFusePath(fs, '/work/link');
   await symlinkFusePath(fs, '/shared/\ufefflive/playlist', '/work/link');
   expect(await call({ operation: 'realpath', path: bytes('link') })).toEqual(bytes('/shared/\ufefflive/playlist'));
   await expect(call({ operation: 'path-access', path: bytes('link'), mode: 8 })).rejects.toMatchObject({ code: 'EINVAL', syscall: 'access' });
   return { exitCode: 1 };
  },
 });
 await runtime.execute(invocation, new AbortController().signal);
 expect(access.mock.calls.filter(call => call[1] === 2)).toHaveLength(1);
 expect(open).not.toHaveBeenCalled();
});

it('bounds canonical realpath bytes without opening the target', async () => {
 const credential = {};
 const fs = await fileSystem({ '/long/path': new Uint8Array(), '/work/file': new Uint8Array() });
 await symlinkFusePath(fs, '/long/path', '/work/link');
 const open = vi.spyOn(fs, 'open');
 const runtime = createJobBinding({ ...invocation, credential, fs,
  maxHandles: 1, maxCallbacks: 1, maxIoBytes: 9,
  prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
  run: async input => {
   await expect(input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: 'resolve', fileId: 'link', stage: 'native-realpath', operation: 'realpath', path: bytes('link') })).rejects.toMatchObject({ code: 'EFBIG', syscall: 'realpath' });
   return { exitCode: 1 };
  },
 });
 await runtime.execute(invocation, new AbortController().signal);
 expect(open).not.toHaveBeenCalled();
});

it.each(['path-access', 'realpath'] as const)('preserves native lookup refusal during %s without consulting scratch files', async operation => {
 const credential = {};
 const fs = await fileSystem();
 const refused = new FsError('ENOTSUP', { syscall: 'lookup' });
 vi.spyOn(fs, 'lookup').mockRejectedValue(refused);
 const open = vi.spyOn(fs, 'open');
 const runtime = createJobBinding({ ...invocation, credential, fs,
  maxHandles: 1, maxCallbacks: 2,
  prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
  run: async input => {
   const request = { sessionId: 's', epoch: 'e', jobId: input.jobId, fileId: 'link', stage: 'native-access', operation };
   await expect(input.access(credential, { ...request, callbackId: 'missing', path: bytes('link') })).rejects.toBe(refused);
   await expect(input.access(credential, { ...request, callbackId: 'non-utf8', path: [255] })).rejects.toBe(refused);
   return { exitCode: 1 };
  },
 });
 await runtime.execute(invocation, new AbortController().signal);
 expect(open).not.toHaveBeenCalled();
});

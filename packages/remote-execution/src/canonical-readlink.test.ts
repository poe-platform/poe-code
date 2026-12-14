import { expect, it, vi } from 'vitest';
import { createJobBinding } from './job-binding.js';
import { symlinkFusePath } from '@poe-platform/safe-fs/runtime-core';
import { fileSystem } from '../testing/filesystem.js';

const bytes = (value: string) => Array.from(new TextEncoder().encode(value));
const invocation = {
  sessionId: 's', epoch: 'e', buildId: 'build', sourceAuthorityId: 'source', bindingId: 'grant',
  materializationId: 'm', manifestId: 'manifest', manifestRevision: 'r', directoryRevision: 'd',
  cwd: bytes('/work'), originalArgv: [bytes('link')],
};

it.each([
  ['embedded NUL', new TextEncoder().encode('a\0b'), 'EIO'],
  ['empty target', new Uint8Array(), 'EIO'],
  ['non-byte target', undefined, 'EIO'],
  ['text target', 'target', 'EIO'],
] as const)('refuses a canonical readlink %s without manufacturing target bytes', async (_name, target, code) => {
  const credential = {};
  const fs = await fileSystem();
  await symlinkFusePath(fs, 'file', '/work/link');
  const readlink = vi.spyOn(fs, 'readlink').mockResolvedValue(target as Uint8Array);
  const runtime = createJobBinding({
    ...invocation, credential, fs,
    maxHandles: 1, maxCallbacks: 2,
    prepare: async () => ({ ...invocation, state: 'ready', entries: [],
      readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
    run: async input => {
      await expect(input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId,
        callbackId: 'readlink', fileId: 'link', stage: 'native-readlink', operation: 'readlink', path: bytes('link') }))
        .rejects.toMatchObject({ code, syscall: 'readlink' });
      return { exitCode: 1 };
    },
  });
  await runtime.execute(invocation, new AbortController().signal);
  expect(readlink).toHaveBeenCalledOnce();
});

it('preserves BOM, relative spelling and Unicode in a live canonical link target', async () => {
  const credential = {}; let target = '\ufeff../first/😀';
  const fs = await fileSystem();
  await symlinkFusePath(fs, 'file', '/work/link');
  vi.spyOn(fs, 'readlink').mockImplementation(async () => new TextEncoder().encode(target));
  const runtime = createJobBinding({
    ...invocation, credential, fs,
    maxHandles: 1, maxCallbacks: 2,
    prepare: async () => ({ ...invocation, state: 'ready', entries: [],
      readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
    run: async input => {
      for (const callbackId of ['first', 'second']) {
        expect(await input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId,
          callbackId, fileId: 'link', stage: 'native-readlink', operation: 'readlink', path: bytes('link') }))
          .toEqual(bytes(target));
        target = '\ufeff../../live/playlist';
      }
      return { exitCode: 0 };
    },
  });
  await runtime.execute(invocation, new AbortController().signal);
});

it.each([false, true])('admits raw link bytes using the intrinsic span and ignores overridden iterators (oversized=%s)', async oversized => {
  const credential = {};
  const fs = await fileSystem();
  await symlinkFusePath(fs, 'file', '/work/link');
  const target = Uint8Array.of(255, 254);
  Object.defineProperty(target, 'length', { value: 1 });
  Object.defineProperty(target, 'byteLength', { value: 1 });
  const iterator = vi.fn(() => { throw new Error('target iterator is not byte authority'); });
  Object.defineProperty(target, Symbol.iterator, { value: iterator });
  vi.spyOn(fs, 'readlink').mockResolvedValue(target);
  const runtime = createJobBinding({ ...invocation, credential, fs,
    maxHandles: 1, maxCallbacks: 1, maxIoBytes: oversized ? 1 : 2,
    prepare: async () => ({ ...invocation, state: 'ready', entries: [],
      readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
    run: async input => {
      const result = input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId,
        callbackId: 'link', fileId: 'link', stage: 'native-readlink', operation: 'readlink', path: bytes('link') });
      if (oversized) await expect(result).rejects.toMatchObject({ code: 'EFBIG', syscall: 'readlink' });
      else await expect(result).resolves.toEqual([255, 254]);
      expect(iterator).not.toHaveBeenCalled();
      return { exitCode: 0 };
    },
  });
  await runtime.execute(invocation, new AbortController().signal);
});

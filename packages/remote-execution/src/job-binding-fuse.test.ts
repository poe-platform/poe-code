import { writeFuseFile, removeFusePath, readFuseFile } from '@poe-platform/safe-fs/core';
import { expect, it, vi, onTestFinished } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs';
import { createJobBinding } from './job-binding.js';

const bytes = (s: string) => Array.from(new TextEncoder().encode(s));
const invocation = { sessionId: 's', epoch: 'e', buildId: 'b', sourceAuthorityId: 'a', bindingId: 'i', materializationId: 'm', manifestId: 'f', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/'), originalArgv: [] };
it('keeps native file authority after replacement and retires its acquisitions', async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, '/input', Uint8Array.of(1, 2));
  const fs = memory;
  const release = vi.spyOn(fs, 'release');
  const credential = {};
  const job = createJobBinding({ ...invocation, fs, credential, maxCallbacks: 10, maxHandles: 2,
    prepare: async input => ({ ...input, state: 'ready', entries: [{ state: 'applied' }], readiness: [{ kind: 'required', identity: 'tree', state: 'complete' }] }),
    async run(run) {
      let sequence = 0;
      const access = (request: object) => run.access(credential, { sessionId: 's', epoch: 'e', jobId: run.jobId, callbackId: String(++sequence), fileId: 'f', stage: 'read', ...request } as never);
      const opened = await access({ operation: 'open', path: bytes('/input') }) as { handle: string };
      await removeFusePath(memory, '/input');
      await writeFuseFile(memory, '/input', Uint8Array.of(9));
      release.mockClear();
      expect(await access({ operation: 'read', handle: opened.handle, position: '0', maxBytes: 2 })).toEqual(Uint8Array.of(1, 2));
      expect(await access({ operation: 'stat', handle: opened.handle })).toMatchObject({ size: 2n });
      expect(await access({ operation: 'path-stat', path: bytes('/input') })).toMatchObject({ size: 1n });
      return { exitCode: 0 };
    },
  });
  await job.execute(invocation, new AbortController().signal);
  expect(release).toHaveBeenCalledOnce();
});

it('uses exact native offsets and replays a settled mutation only once', async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, '/output', Uint8Array.of(1));
  const fs = memory;
  const write = vi.spyOn(fs, 'write');
  const credential = {};
  const job = createJobBinding({ ...invocation, fs, credential, maxCallbacks: 10, maxHandles: 2,
    prepare: async input => ({ ...input, state: 'ready', entries: [{ state: 'applied' }], readiness: [{ kind: 'required', identity: 'tree', state: 'complete' }] }),
    async run(run) {
      const common = { sessionId: 's', epoch: 'e', jobId: run.jobId, fileId: 'f', stage: 'write' };
      const opened = await run.access(credential, { ...common, callbackId: 'open', operation: 'open', access: 'readwrite', path: bytes('/output') }) as { handle: string };
      const request = { ...common, callbackId: 'write', operation: 'write' as const, handle: opened.handle, position: '0', bytes: [2] };
      expect(await run.access(credential, request)).toBe(1);
      expect(await run.access(credential, request)).toBe(1);
      expect(write).toHaveBeenCalledOnce();
      expect(write.mock.calls[0]![2]).toBe(0n);
      await run.access(credential, { ...common, callbackId: 'append', operation: 'append', handle: opened.handle, bytes: [3] });
      await run.access(credential, { ...common, callbackId: 'truncate', operation: 'truncate', handle: opened.handle, length: '1' });
      expect(await run.access(credential, { ...common, callbackId: 'stat', operation: 'stat', handle: opened.handle })).toMatchObject({ size: 1n });
      return { exitCode: 0 };
    },
  });
  await job.execute(invocation, new AbortController().signal);
  expect(await readFuseFile(memory, '/output')).toEqual(Uint8Array.of(2));
});

it('pins native operation receivers before asynchronous preparation can replace them', async () => {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, '/input', Uint8Array.of(7));
  const fs = memory;
  const original = fs.read;
  const replacement = vi.fn(async () => Uint8Array.of(9));
  const credential = {};
  const job = createJobBinding({ ...invocation, fs, credential, maxCallbacks: 10, maxHandles: 2,
    prepare: async input => {
      fs.read = replacement;
      return { ...input, state: 'ready', entries: [{ state: 'applied' }], readiness: [{ kind: 'required', identity: 'tree', state: 'complete' }] };
    },
    async run(run) {
      const common = { sessionId: 's', epoch: 'e', jobId: run.jobId, fileId: 'f', stage: 'read' };
      const opened = await run.access(credential, { ...common, callbackId: 'open', operation: 'open', path: bytes('/input') }) as { handle: string };
      expect(await run.access(credential, { ...common, callbackId: 'read', operation: 'read', handle: opened.handle, position: '0', maxBytes: 1 })).toEqual(Uint8Array.of(7));
      expect(replacement).not.toHaveBeenCalled();
      return { exitCode: 0 };
    },
  });
  try { await job.execute(invocation, new AbortController().signal); }
  finally { fs.read = original; }
});

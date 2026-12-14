import { mkdirFusePath, writeFuseFile } from '@poe-platform/safe-fs/core';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs';
import { createDescriptorMaterialization } from './descriptors.js';
import { createJobBinding, type JobFileRequest } from './job-binding.js';
import { admitCanonicalMetadata } from './canonical-metadata.js';

const bytes = (value: string) => Array.from(new TextEncoder().encode(value));
const invocation = { sessionId: 's', epoch: 'e', buildId: 'build', sourceAuthorityId: 'source', bindingId: 'grant', materializationId: 'm', manifestId: 'manifest', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/work'), originalArgv: [] };
const invalid = [{ size: -1n }, { size: 1 }, { size: 9223372036854775808n }, { atimeNs: NaN }, { mtimeNs: Infinity }, { mode: -1 }, { allocatedBytes: -1n }, { uid: 4294967296 }, { nlink: 0.5 }, { type: 'unknown' }, { size: undefined }];

it.each(['stat', 'lstat'] as const)('captures exact contract metadata from prototype accessors at %s', syscall => {
 let observations = 0;
 const stat = Object.create({ type: 'directory', size: 0n, mode: 0o40755,
  get atimeNs() { observations++; return 1500000n; }, mtimeNs: 2n, ctimeNs: 3n,
  allocatedBytes: 0n, nlink: 2n });
 expect(admitCanonicalMetadata(stat, syscall)).toEqual({ type: 'directory', size: 0n, mode: 0o40755,
  atimeNs: 1500000n, mtimeNs: 2n, ctimeNs: 3n, allocatedBytes: 0n, nlink: 2n });
 expect(observations).toBe(1);
});

it('never observes private identity or extension payloads when admitting remote metadata', () => {
 const stat = { type: 'file' as const, size: 1n, mode: 0o644, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n };
 for (const key of ['revision', 'identityDomain', 'dev', 'ino', 'extension']) {
  Object.defineProperty(stat, key, { enumerable: true, get() { throw new Error('private backend payload'); } });
 }
 expect(admitCanonicalMetadata(stat, 'stat')).toEqual({ type: 'file', size: 1n, mode: 0o644,
  atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n });
});

it('preserves large sparse sizes and signed nanoseconds without numeric conversion', () => {
 let atime = -500000n; let observations = 0;
 const stat = { type: 'file' as const, size: 9007199254740993n, allocatedBytes: 4096n,
  mode: 0o100644, uid: 4294967295, gid: 0, nlink: 0n,
  get atimeNs() { observations++; return atime; }, mtimeNs: -1250000n, ctimeNs: 0n };
 const first = admitCanonicalMetadata(stat, 'stat');
 expect(observations).toBe(1);
 expect(first).toEqual({ type: 'file', size: 9007199254740993n, allocatedBytes: 4096n,
  mode: 0o100644, uid: 4294967295, gid: 0, nlink: 0n,
  atimeNs: -500000n, mtimeNs: -1250000n, ctimeNs: 0n });
 atime = 10500000n;
 expect(admitCanonicalMetadata(stat, 'lstat').atimeNs).toBe(10500000n);
 expect(first.atimeNs).toBe(-500000n);
 expect(observations).toBe(2);
});

it.each(invalid)('refuses invalid native metadata %o at pathname and descriptor stat stages', async change => {
 const stat = { type: 'file' as const, size: 1n, mode: 0o644, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n, ...change };
 const signal = new AbortController().signal;
 const descriptors = createDescriptorMaterialization({ handles: { acquire: async () => ({ identity: {}, stat: async () => stat as never, close: async () => {} }) }, maxHandles: 1, maxIoBytes: 1 });
 try {
  const opened = await descriptors.acquire(3, ['stat'], signal);
  await expect(descriptors.stat(opened.handle, signal)).rejects.toMatchObject({ code: 'EIO', syscall: 'stat' });
 } finally { await descriptors.dispose(); }
 const memory = createMemoryFuseFileSystem();
 await mkdirFusePath(memory, '/work'); await writeFuseFile(memory, '/work/input', Uint8Array.of(1));
 const core = memory;
 const work = await core.lookup(core.root, new TextEncoder().encode('work'));
 const file = await core.lookup(work.ino, new TextEncoder().encode('input'));
 const getattr = core.getattr;
 core.getattr = async (...args) => args[0] === file.ino ? stat as never : getattr(...args);
 const credential = {};
 const runtime = createJobBinding({ ...invocation, credential, fs: core,
  maxHandles: 1, maxCallbacks: 2,
  prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
  run: async input => {
   for (const operation of ['path-stat', 'path-lstat'] as const) {
    const request: JobFileRequest = { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: operation, fileId: 'input', stage: 'native-metadata', operation, path: bytes('input') };
    await expect(input.access(credential, request)).rejects.toMatchObject({ code: 'EIO', syscall: operation === 'path-stat' ? 'stat' : 'lstat' });
   }
   return { exitCode: 1 };
  },
 });
 try { await runtime.execute(invocation, signal); }
 finally { await core.destroy(); }
});

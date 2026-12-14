import { expect, it, vi } from 'vitest';
import type { FuseFileSystem } from '@poe-platform/safe-fs/contracts';
import { FsError } from '@poe-platform/safe-fs/contracts/errors';
import { mkdirFusePath, symlinkFusePath } from '@poe-platform/safe-fs/runtime-core';
import { fileSystem } from '../testing/filesystem.js';
import { createJobBinding, type JobFileRequest } from './job-binding.js';

const bytes = (value: string) => Array.from(new TextEncoder().encode(value));
const invocation = { sessionId: 's', epoch: 'e', buildId: 'build', sourceAuthorityId: 'source', bindingId: 'grant', materializationId: 'm', manifestId: 'manifest', manifestRevision: 'r', directoryRevision: 'd', cwd: bytes('/work'), originalArgv: [] };

it.each(['create', 'rename', 'unlink', 'readdir', 'path-access', 'realpath', 'path-stat', 'path-lstat', 'readlink', 'symlink', 'mkdir', 'rmdir', 'capabilities', 'descriptor-acquire'] as const)(
 'retains native %s authority when issued without freezing live observations', async operation => {
  const credential = {};
  let live = 1;
  const fs = await fileSystem({ '/work/resource': new Uint8Array(), '/work/file': new Uint8Array() });
  const operand = ['create', 'symlink', 'mkdir'].includes(operation) ? 'new' : operation === 'rmdir' || operation === 'readdir' ? 'directory' : operation === 'readlink' ? 'link' : 'resource';
  await mkdirFusePath(fs, '/work/directory');
  await symlinkFusePath(fs, 'file', '/work/link');
  const methods: Record<string, keyof FuseFileSystem> = { 'path-access': 'access', 'path-stat': 'getattr', 'path-lstat': 'getattr', realpath: 'lookup', capabilities: 'access' };
  const method = methods[operation] ?? operation as keyof FuseFileSystem;
  const close = vi.fn(async () => {});
  const handles = { acquire: vi.fn(async () => ({ identity: {}, close })) };
  const owner = operation === 'descriptor-acquire' ? handles : fs;
  const key = operation === 'descriptor-acquire' ? 'acquire' : method;
  const original = Reflect.get(owner, key) as (...args: unknown[]) => Promise<unknown>;
  const canonical = vi.fn(async function (this: unknown, ...args: unknown[]) {
   if (operation === 'readlink') return new TextEncoder().encode(`target-${live}`);
   if (operation === 'capabilities' && args[1] === 2 && live === 2) throw new FsError('EROFS');
   const result = await original.apply(this, args);
   if ((operation === 'path-stat' || operation === 'path-lstat') && (result as { type: string }).type === 'file')
    return { ...result as object, size: BigInt(live) };
   return result;
  });
  Reflect.set(owner, key, canonical);
  const scratch = vi.fn(async () => { throw new Error('scratch authority substituted'); });
  const runtime = createJobBinding({ ...invocation, credential, fs, handles, maxHandles: 1, maxCallbacks: 1,
   prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
   run: async input => {
    const result = await input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: 'access', fileId: 'resource', stage: 'native-access', operation, path: bytes(operand), destination: bytes('destination'), target: bytes('target'), flag: 'w', fd: 3, rights: [] } as JobFileRequest);
    if (operation === 'realpath') expect(result).toEqual(bytes('/work/resource'));
    if (operation === 'readlink') expect(result).toEqual(bytes('target-2'));
    if (operation === 'path-stat' || operation === 'path-lstat') expect(result).toMatchObject({ size: 2n });
    if (operation === 'capabilities') expect(result).toMatchObject({ readOnly: true, write: false });
    return { exitCode: 1 };
   },
  });
  Reflect.set(owner, key, scratch);
  live = 2;
  await runtime.execute(invocation, new AbortController().signal);
  expect(canonical).toHaveBeenCalled();
  expect(canonical.mock.contexts.every(context => context === owner)).toBe(true);
  expect(scratch).not.toHaveBeenCalled();
  if (operation === 'descriptor-acquire') expect(close).toHaveBeenCalledOnce();
 });

it.each(['create', 'readdir', 'readlink'] as const)('does not upgrade refused native %s authority after issuance', async operation => {
 const credential = {};
 const fs = await fileSystem();
 await symlinkFusePath(fs, 'file', '/work/link');
 const refused = new FsError('ENOTSUP', { syscall: operation });
 Reflect.set(fs, operation, operation === 'create' ? undefined : async () => { throw refused; });
 const added = vi.fn(async () => { throw new Error('unadmitted authority'); });
 const runtime = createJobBinding({ ...invocation, credential, fs, maxHandles: 1, maxCallbacks: 1,
  prepare: async () => ({ ...invocation, state: 'ready', entries: [], readiness: [{ kind: 'required', identity: 'namespace', state: 'complete' }] }),
  run: async input => {
   await expect(input.access(credential, { sessionId: 's', epoch: 'e', jobId: input.jobId, callbackId: 'access', fileId: 'resource', stage: 'native-access', operation, path: bytes(operation === 'readdir' ? '.' : operation === 'readlink' ? 'link' : 'new') } as JobFileRequest)).rejects.toMatchObject({ code: 'ENOTSUP' });
   return { exitCode: 1 };
  },
 });
 Reflect.set(fs, operation, added);
 await runtime.execute(invocation, new AbortController().signal);
 expect(added).not.toHaveBeenCalled();
});

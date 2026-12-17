import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { mkdirFusePath, renameFusePath } from '../src/fs/fuse-path-mutations.js';
import { readFuseDirectory, readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { PythonFileSystem } from '../src/python/filesystem.js';

const bytes = (text: string) => new TextEncoder().encode(text);

it('resolves directory-relative operations through retained identities after rename and replacement', async () => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: '/', maxOpenFiles: 4, maxTransferBytes: 8 });
  try {
    await mkdirFusePath(fs, '/old');
    await mkdirFusePath(fs, '/target');
    await writeFuseFile(fs, '/old/file', bytes('original'));
    const directory = await service.dispatch({ op: 'directoryOpen', args: ['/old'] });
    const targetDirectory = await service.dispatch({ op: 'directoryOpen', args: ['/target'] });
    await renameFusePath(fs, '/old', '/moved');
    await mkdirFusePath(fs, '/old');
    await writeFuseFile(fs, '/old/file', bytes('decoy'));
    expect(await service.dispatch({ op: 'stat', args: ['file'], directory })).toMatchObject({ attr: { size: 8n } });
    const fd = await service.dispatch({ op: 'open', args: ['file', 2], directory });
    expect(await service.dispatch({ op: 'read', args: [fd, 8, 0] })).toEqual(bytes('original'));
    expect(await service.dispatch({ op: 'write', args: [fd, bytes('X'), 0] })).toBe(1);
    await service.dispatch({ op: 'close', args: [fd] });
    await service.dispatch({ op: 'mkdir', args: ['nested'], directory });
    const nested = await service.dispatch({ op: 'directoryOpen', args: ['nested'], directory });
    await service.dispatch({ op: 'mkdir', args: ['child'], directory: nested });
    await service.dispatch({ op: 'close', args: [nested] });
    await service.dispatch({ op: 'rename', args: ['nested', 'renamed'], directory, targetDirectory });
    await service.dispatch({ op: 'link', args: ['file', 'hard'], directory, targetDirectory });
    await service.dispatch({ op: 'symlink', args: ['file', 'soft'], directory });
    expect(await service.dispatch({ op: 'readlink', args: ['soft'], directory })).toBe('file');
    expect(await service.dispatch({ op: 'stat', args: ['soft'], directory })).toMatchObject({ attr: { size: 8n } });
    await service.dispatch({ op: 'rm', args: ['soft'], directory });
    await service.dispatch({ op: 'rmdir', args: ['renamed/child'], directory: targetDirectory });
    expect(await readFuseDirectory(fs, '/old')).toHaveLength(1);
    expect(await readFuseFile(fs, '/old/file')).toEqual(bytes('decoy'));
    expect(await readFuseFile(fs, '/target/hard')).toEqual(bytes('Xriginal'));
    await expect(service.dispatch({ op: 'stat', args: ['../old/file'], directory })).rejects.toMatchObject({ code: 'EACCES' });
    await expect(service.dispatch({ op: 'stat', args: ['missing'], directory })).rejects.toMatchObject({ code: 'ENOENT' });
    await service.dispatch({ op: 'close', args: [directory] });
    await expect(service.dispatch({ op: 'mkdir', args: ['unwanted'], directory })).rejects.toMatchObject({ code: 'EBADF' });
    expect(await readFuseDirectory(fs, '/moved')).toHaveLength(1);
    expect(await service.dispatch({ op: 'stat', args: ['/old/file'] })).toMatchObject({ attr: { size: 5n } });
  } finally { await service.close(); await fs.destroy(); }
});

it('keeps directory-relative requests inside the retained boundary and descriptor limits', async () => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: '/elsewhere', maxOpenFiles: 2, maxTransferBytes: 2 });
  try {
    await mkdirFusePath(fs, '/work');
    const directory = await service.dispatch({ op: 'directoryOpen', args: ['/work'] });
    const fd = await service.dispatch({ op: 'open', args: ['file', 64 | 2], directory });
    await expect(service.dispatch({ op: 'open', args: ['extra', 64], directory })).rejects.toMatchObject({ code: 'EMFILE' });
    await expect(service.dispatch({ op: 'write', args: [fd, bytes('big'), 0] })).rejects.toMatchObject({ code: 'EFBIG' });
    await service.dispatch({ op: 'close', args: [fd] });
    await service.dispatch({ op: 'symlink', args: ['../outside', 'escape'], directory });
    await expect(service.dispatch({ op: 'open', args: ['escape', 64], directory })).rejects.toMatchObject({ code: 'EACCES' });
    for (const id of [0, -1, 1.5, '1']) {
      await expect(service.dispatch({ op: 'mkdir', args: ['extra'], directory: id })).rejects.toMatchObject({ code: 'EINVAL' });
    }
    await expect(service.dispatch({ op: 'stat', args: ['file'], targetDirectory: directory })).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(service.dispatch({ op: 'read', args: [fd, 1, 0], directory })).rejects.toMatchObject({ code: 'EINVAL' });
    expect((await readFuseDirectory(fs, '/work')).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(['escape', 'file']);
    expect((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name))).toEqual(['work']);
  } finally { await service.close(); await fs.destroy(); }
});

it('preserves ordinary destination dotdot traversal without a directory binding', async () => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    await writeFuseFile(fs, '/source', bytes('data'));
    await service.dispatch({ op: 'rename', args: ['/source', '/../renamed'] });
    await service.dispatch({ op: 'link', args: ['/renamed', '/../linked'] });
    expect(await readFuseFile(fs, '/linked')).toEqual(bytes('data'));
  } finally { await service.close(); await fs.destroy(); }
});

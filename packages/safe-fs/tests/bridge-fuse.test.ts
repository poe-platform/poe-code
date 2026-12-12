import assert from "node:assert/strict";
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';
import { readFuseFile, writeFuseFile, statFusePath } from '../src/fs/fuse-runtime.js';
import { mkdirFusePath, symlinkFusePath, linkFusePath } from '../src/fs/fuse-path-mutations.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';

import { FsError } from '../src/contracts/errors.js';
import { createS3FuseFileSystem } from '../src/fs/s3/fuse.js';
import { MockS3Client } from '../src/fs/s3/mock.js';
import { createWebDavFuseFileSystem } from '../src/fs/webdav/webdav.js';
import { MockDav } from './migration/fs/webdav/mock.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const method of ['rename', 'copyFile'] as const) {
  it(`retains both caller operands in ${method} errors`, async () => {
    const core = createMemoryFuseFileSystem();
    await mkdirFusePath(core, '/work');
    const bridge = createNodeFsBridge(core, { cwd: '/work' });
    try {
      await expect(bridge[method]('missing', 'destination')).rejects.toMatchObject({
        code: 'ENOENT', syscall: method, path: 'missing', dest: 'destination',
      });
      const reason = new Error('provider failed');
      core.lookup = async () => { throw reason; };
      await expect(bridge[method]('missing', 'destination')).rejects.toBe(reason);
    } finally { await core.destroy(); }
  });
}

for (const root of ['/', '/confined']) for (const mode of [undefined, 0o755, 0o777]) {
  it(`preserves directory mode ${mode} through the bridge rooted at ${root}`, async () => {
    const core = createMemoryFuseFileSystem();
    const scoped = scopeFuseFileSystem(core, () => {}, new AbortController().signal, { creationMask: 0o077 });
    const bridge = createNodeFsBridge(scoped, { cwd: root });
    try {
      await bridge.mkdir('parent/child', { recursive: true, mode });
      for (const path of [...(root === '/' ? [] : [root]), `${root === '/' ? '' : root}/parent`, `${root === '/' ? '' : root}/parent/child`]) {
        expect((await statFusePath(core, path)).mode! & 0o777).toBe(mode ?? 0o700);
      }
    } finally { await scoped.destroy(); await core.destroy(); }
  });
}

for (const method of ['writeFile', 'appendFile'] as const) for (const mode of [undefined, 0o640, 0o666]) {
  it(`preserves file creation mode ${mode} through bridge ${method}`, async () => {
    const core = createMemoryFuseFileSystem();
    const scoped = scopeFuseFileSystem(core, () => {}, new AbortController().signal, { creationMask: 0o077 });
    const bridge = createNodeFsBridge(scoped);
    try {
      await bridge[method]('/file', 'private', { mode });
      expect((await statFusePath(core, '/file')).mode! & 0o777).toBe(mode ?? 0o600);
    } finally { await scoped.destroy(); await core.destroy(); }
  });
}

it('runs the Node filesystem surface directly on retained FUSE authority', async () => {
  const core = createMemoryFuseFileSystem();
  const fs = createNodeFsBridge(core);
  try {
    await fs.mkdir('/work/sub', { recursive: true });
    await fs.writeFile('/work/file', 'value');
    await fs.appendFile('/work/file', '!');
    expect(await fs.readFile('/work/file', 'utf8')).toBe('value!');
    expect((await fs.stat('/work/file')).size).toBe(6);
    await fs.link('/work/file', '/work/alias');
    await fs.rename('/work/alias', '/work/moved');
    await fs.chmod('/work/moved', 0o600);
    await fs.truncate('/work/moved', 3);
    expect(await fs.readFile('/work/file', 'utf8')).toBe('val');
    await fs.symlink('file', '/work/link');
    expect(await fs.readlink('/work/link')).toBe('file');
    expect(await fs.realpath('/work/link')).toBe('/work/file');
    expect((await fs.lstat('/work/link')).isSymbolicLink()).toBe(true);
    expect((await fs.readdir('/work')).sort()).toEqual(['file', 'link', 'moved', 'sub']);
    await fs.rm('/work', { recursive: true, force: true });
    expect(await fs.readdir('/')).toEqual([]);
  } finally { await core.destroy(); }
});

it('confines direct FUSE bridge operations to a retained root during replacement', async () => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, '/grant');
  await mkdirFusePath(core, '/outside');
  await writeFuseFile(core, '/grant/file', bytes('inside'));
  await writeFuseFile(core, '/outside/file', bytes('outside'));
  await symlinkFusePath(core, '/outside/file', '/grant/escape');
  const fs = createNodeFsBridge(core, { cwd: '/grant' });
  try {
    expect(await fs.readFile('file', 'utf8')).toBe('inside');
    await expect(fs.readFile('escape', 'utf8')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(fs.writeFile('../outside/file', 'changed')).rejects.toMatchObject({ code: 'EACCES' });
    expect(await readFuseFile(core, '/outside/file')).toEqual(bytes('outside'));
  } finally { await core.destroy(); }
});

it('refuses copying when the backend cannot establish distinct inode identity', async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, '/source', bytes('source'));
  await writeFuseFile(core, '/destination', bytes('destination'));
  const fs = createNodeFsBridge({ ...core, sameInode: async () => undefined });
  await expect(fs.copyFile('/source', '/destination')).rejects.toMatchObject({ code: 'ENOTSUP' });
  expect(await readFuseFile(core, '/source')).toEqual(bytes('source'));
  expect(await readFuseFile(core, '/destination')).toEqual(bytes('destination'));
  await core.destroy();
});


for (const provider of ['S3', 'WebDAV']) {
  it(`copies new ${provider} outputs without invented metadata or published identity`, async () => {
    const core = provider === 'S3'
      ? createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ['bucket'] }), bucket: 'bucket' })
      : createWebDavFuseFileSystem({ baseUrl: 'https://example.test/dav/', fetch: new MockDav().fetch });
    const bridge = createNodeFsBridge(core);
    const contents = Uint8Array.from({ length: 131073 }, (_, index) => index % 256);
    try {
      await writeFuseFile(core, '/source', contents);
      await bridge.copyFile('/source', '/copy');
      assert.deepEqual(await readFuseFile(core, '/copy'), contents);
      await writeFuseFile(core, '/source', bytes('changed'));
      await expect(bridge.copyFile('/source', '/copy', 1)).rejects.toMatchObject({ code: 'EEXIST' });
      assert.deepEqual(await readFuseFile(core, '/copy'), contents);
      await bridge.copyFile('/source', '/exclusive', 1);
      expect(await readFuseFile(core, '/exclusive')).toEqual(bytes('changed'));
      await bridge.copyFile('/source', '/copy');
      expect(await readFuseFile(core, '/copy')).toEqual(bytes('changed'));
      expect(await readFuseFile(core, '/source')).toEqual(bytes('changed'));
    } finally { await core.destroy(); }
  });
}

it('preserves known source permissions when creating a copied file', async () => {
  const core = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(core, '/source', bytes('source'), { mode: 0o640 });
    await createNodeFsBridge(core).copyFile('/source', '/copy');
    expect((await statFusePath(core, '/copy')).mode! & 0o7777).toBe(0o640);
  } finally { await core.destroy(); }
});

it('keeps alias checks when creation races with an existing destination', async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, '/source', bytes('source'));
  await linkFusePath(core, '/source', '/alias');
  let hidden = false;
  const bridge = createNodeFsBridge({
    ...core,
    async lookup(parent, name, options) {
      if (!hidden && new TextDecoder().decode(name) === 'alias') {
        hidden = true;
        throw new FsError('ENOENT');
      }
      return core.lookup(parent, name, options);
    },
  });
  try {
    await expect(bridge.copyFile('/source', '/alias')).rejects.toMatchObject({ code: 'EINVAL' });
    expect(hidden).toBe(true);
    expect(await readFuseFile(core, '/source')).toEqual(bytes('source'));
    expect(await readFuseFile(core, '/alias')).toEqual(bytes('source'));
  } finally { await core.destroy(); }
});

for (const source of ['/directory', '/absent']) for (const mode of [0, 1]) {
  for (const [destination, code] of [
    ['/file', mode === 1 ? 'EEXIST' : 'EISDIR'],
    ['/directory', mode === 1 ? 'EEXIST' : 'EISDIR'],
    ['/missing', 'EISDIR'],
    ['/absent/child', 'ENOENT'],
    ['/file/child', 'ENOTDIR'],
  ] as const) {
    it(`orders copyFile(${source}, ${destination}, ${mode}) failures without changing the destination`, async () => {
      const core = createMemoryFuseFileSystem();
      const bridge = createNodeFsBridge(core);
      try {
        await mkdirFusePath(core, '/directory');
        await writeFuseFile(core, '/file', bytes('preserved'));
        await expect(bridge.copyFile(source, destination, mode)).rejects.toMatchObject({
          code: source === '/absent' ? 'ENOENT' : code,
          syscall: 'copyFile', path: source, dest: destination,
        });
        expect(await readFuseFile(core, '/file')).toEqual(bytes('preserved'));
        expect((await bridge.readdir('/')).sort()).toEqual(['directory', 'file']);
      } finally { await core.destroy(); }
    });
  }
}

for (const source of ['/file', '/directory', '/absent']) for (const mode of [0, 1]) {
  for (const [destination, code] of [
    ['/file/', 'ENOTDIR'],
    ['/directory/', 'EISDIR'],
    ['/missing/', 'ENOENT'],
    ['/absent/child/', 'ENOENT'],
    ['/file/child/', 'ENOTDIR'],
    ['/', 'EISDIR'],
    ['/directory/.', mode === 1 ? 'EEXIST' : 'EISDIR'],
    ['/file/.', 'ENOTDIR'],
  ] as const) {
    it(`preserves complete copyFile destination traversal for ${source} -> ${destination} with mode ${mode}`, async () => {
      const core = createMemoryFuseFileSystem();
      const bridge = createNodeFsBridge(core);
      try {
        await mkdirFusePath(core, '/directory');
        await writeFuseFile(core, '/file', bytes('preserved'));
        await expect(bridge.copyFile(source, destination, mode)).rejects.toMatchObject({
          code: source === '/absent' ? 'ENOENT' : code,
        });
        expect(await readFuseFile(core, '/file')).toEqual(bytes('preserved'));
        expect((await bridge.readdir('/')).sort()).toEqual(['directory', 'file']);
      } finally { await core.destroy(); }
    });
  }
}

it('validates directory copy destinations when the provider rejects directory file handles', async () => {
  const core = createMemoryFuseFileSystem();
  const bridge = createNodeFsBridge({
    ...core,
    async open(ino, options) {
      if ((await core.getattr(ino)).type === 'directory') throw new FsError('EISDIR');
      return core.open(ino, options);
    },
  });
  try {
    await mkdirFusePath(core, '/dir/child', { recursive: true });
    await writeFuseFile(core, '/alpha', bytes('preserved'));
    await expect(bridge.copyFile('/dir/child', '/alpha', 1)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(bridge.copyFile('/dir/child', '/missing/child')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(bridge.copyFile('/dir/child', '/alpha/child')).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(bridge.copyFile('/dir/child', '/alpha/')).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(await readFuseFile(core, '/alpha')).toEqual(bytes('preserved'));
    expect((await bridge.readdir('/')).sort()).toEqual(['alpha', 'dir']);
  } finally { await core.destroy(); }
});

it('preserves an EISDIR source-open failure when the source is a regular file', async () => {
  const core = createMemoryFuseFileSystem();
  const bridge = createNodeFsBridge({ ...core, async open() { throw new FsError('EISDIR'); } });
  try {
    await writeFuseFile(core, '/source', bytes('source'));
    await writeFuseFile(core, '/destination', bytes('preserved'));
    await expect(bridge.copyFile('/source', '/destination', 1)).rejects.toMatchObject({ code: 'EISDIR' });
    expect(await readFuseFile(core, '/source')).toEqual(bytes('source'));
    expect(await readFuseFile(core, '/destination')).toEqual(bytes('preserved'));
  } finally { await core.destroy(); }
});

for (const result of [true, undefined, 'error', 'abort'] as const) {
  it('rejects copy identity ' + String(result) + ' before opening content handles', async () => {
    const core = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const failure = new FsError('EACCES');
    let opens = 0;
    const bridge = createNodeFsBridge({
      ...core,
      async sameInode() {
        if (result === 'error') throw failure;
        if (result === 'abort') { controller.abort(failure); return undefined; }
        return result;
      },
      async open(...args) { opens++; return core.open(...args); },
    }, {signal: controller.signal});
    try {
      await writeFuseFile(core, '/source', bytes('source'));
      await writeFuseFile(core, '/destination', bytes('preserved'));
      await expect(bridge.copyFile('/source', '/destination')).rejects.toMatchObject({
        code: result === true ? 'EINVAL' : result === undefined ? 'ENOTSUP' : result === 'abort' ? 'ABORT_ERR' : 'EACCES',
      });
      expect(opens).toBe(0);
      expect(await readFuseFile(core, '/source')).toEqual(bytes('source'));
      expect(await readFuseFile(core, '/destination')).toEqual(bytes('preserved'));
    } finally { await core.destroy(); }
  });
}

it('keeps source permission errors ahead of copy destination traversal', async () => {
  const core = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(core, '/source', bytes('source'), {mode: 0});
    await expect(createNodeFsBridge(core).copyFile('/source', '/missing/child')).rejects.toMatchObject({code: 'EACCES'});
  } finally { await core.destroy(); }
});

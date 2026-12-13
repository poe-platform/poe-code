import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posix as path } from 'node:path';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/fs/memory';
import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, resolveFusePath, statFusePath, symlinkFusePath, writeFuseFile } from '@poe-platform/safe-fs/runtime-core';
import * as own from '../dist/workspace-transfer.js';
import * as sdk from "@poe-code/process-runner/workspace-transfer";

const encoder = new TextEncoder(), decoder = new TextDecoder();
async function fixture(t) {
  const local = createMemoryFuseFileSystem(), remote = createMemoryFuseFileSystem();
  t.after(async () => { await local.destroy(); await remote.destroy(); });
  for (const [name, content] of Object.entries({
    '/repo/.gitignore': 'build/\n!build/\n!build/keep\n*.tmp\n!keep.tmp',
    '/repo/.poe-code-ignore': 'private/', '/repo/main.txt': 'original',
    '/repo/keep.tmp': 'keep', '/repo/drop.tmp': 'drop', '/repo/build/keep': 'keep',
    '/repo/build/drop': 'drop', '/repo/nested/.gitignore': '*.log\n!keep.log',
    '/repo/nested/keep.log': 'keep', '/repo/nested/drop.log': 'drop',
    '/repo/private/secret': 'hidden', '/repo/.git/config': 'git'
  })) {
    await mkdirFusePath(local, path.dirname(name), { recursive: true });
    await writeFuseFile(local, name, encoder.encode(content));
  }
  await writeFuseFile(local, '/repo/binary', new Uint8Array([0, 255, 128]));
  await mkdirFusePath(remote, '/workspace');
  await writeFuseFile(remote, '/workspace/prior', encoder.encode('old'));
  return { local, remote, env: { cwd: '/repo', uploadDir: '/upload', workspaceDir: '/workspace', fs: local, remoteFs: remote } };
}
async function snapshot(fs, root) {
  const output = {};
  try { await statFusePath(fs, root); } catch (error) { if (error.code === 'ENOENT') return output; throw error; }
  async function visit(directory) {
    for (const entry of await readFuseDirectory(fs, directory)) {
      const full = directory + '/' + decoder.decode(entry.name);
      if (entry.type === 'directory') await visit(full);
      else if (entry.type === 'file') output[full] = Buffer.from(await readFuseFile(fs, full)).toString('hex');
    }
  }
  await visit(root);
  return output;
}

test('native transfer matches SDK filters, binary bytes, conflict refusal and remote deletion', async t => {
  for (let round = 0; round < 16; round++) {
    const results = [];
    for (const api of [sdk, own]) {
      const { local, remote, env } = await fixture(t), warnings = [];
      const upload = await api.uploadWorkspace(env, { uploadMaxFileMb: round % 2 ? 100 : 0.000005, warn: text => warnings.push(text), workspaceExclude: round % 3 ? [] : ['nested/'] });
      await writeFuseFile(remote, '/workspace/main.txt', encoder.encode('remote'));
      await writeFuseFile(remote, '/workspace/new.txt', new Uint8Array([0, 255, round]));
      await writeFuseFile(local, '/repo/main.txt', encoder.encode(round % 2 ? 'local' : 'original'));
      await removeFusePath(remote, '/workspace/binary', { force: true });
      const download = await api.downloadWorkspace(env, { conflictPolicy: round % 4 ? 'refuse' : 'overwrite' });
      results.push({ upload, warnings, download, local: await snapshot(local, '/repo'), remote: await snapshot(remote, '/workspace'), archive: Buffer.from(await readFuseFile(remote, '/upload/workspace.tar')).toString('hex') });
    }
    assert.deepEqual(results[1], results[0], `round ${round}`);
  }
});

test('native upload rollback matches SDK snapshots and keeps the original failing exception', async t => {
  for (const failure of ['mkdir', 'writeArchive', 'writeFile', 'backup', 'promote', 'archive']) {
    const results = [];
    for (const api of [sdk, own]) {
      const { local, remote, env } = await fixture(t), base = env.remoteFs, fault = new Error('injected ' + failure);
      let failed = false;
      env.remoteFs = { ...base,
        async mkdir(parent, name, options) {
          if (!failed && failure === 'mkdir' && decoder.decode(name).endsWith('.upload-tmp')) { failed = true; throw fault; }
          return base.mkdir(parent, name, options);
        },
        async create(parent, name, options) {
          const leaf = decoder.decode(name);
          if (!failed && ((failure === 'writeArchive' && leaf === 'workspace.tar.upload-tmp') || (failure === 'writeFile' && leaf === 'main.txt'))) { failed = true; throw fault; }
          return base.create(parent, name, options);
        },
        async rename(parent, name, targetParent, targetName, options) {
          const source = decoder.decode(name), target = decoder.decode(targetName);
          if (!failed && ((failure === 'backup' && target.endsWith('.upload-backup')) || (failure === 'promote' && source === 'workspace.upload-tmp') || (failure === 'archive' && source === 'workspace.tar.upload-tmp'))) { failed = true; throw fault; }
          return base.rename(parent, name, targetParent, targetName, options);
        }
      };
      await assert.rejects(api.uploadWorkspace(env, {}), error => error === fault);
      results.push({ local: await snapshot(local, '/repo'), workspace: await snapshot(remote, '/workspace'), staged: await snapshot(remote, '/workspace.upload-tmp'), backup: await snapshot(remote, '/workspace.upload-backup'), upload: await snapshot(remote, '/upload') });
    }
    assert.deepEqual(results[1], results[0], failure);
  }
});

test('workspace exclusion entries preserve embedded newline as one literal pattern', async t => {
  const outputs = [];
  for (const api of [sdk, own]) {
    const { remote, env } = await fixture(t);
    outputs.push({ result: await api.uploadWorkspace(env, { workspaceExclude: ['main\n*'] }), files: await snapshot(remote, '/workspace') });
  }
  assert.deepEqual(outputs[1], outputs[0]);
});

test('workspace transfer admits separate native filesystems with binary conflicts', async t => {
  const outcomes = [];
  for (const api of [sdk, own]) {
    const local = createMemoryFuseFileSystem(), remote = createMemoryFuseFileSystem(), bytes = new Uint8Array([0, 255, 128, 1]);
    t.after(async () => { await local.destroy(); await remote.destroy(); });
    await mkdirFusePath(local, '/repo/src', { recursive: true });
    await writeFuseFile(local, '/repo/.gitignore', encoder.encode('ignored.txt\n'));
    await writeFuseFile(local, '/repo/ignored.txt', encoder.encode('skip'));
    await writeFuseFile(local, '/repo/src/data.bin', bytes);
    const env = { cwd: '/repo', uploadDir: '/stage', workspaceDir: '/workspace', fs: local, remoteFs: remote };
    const upload = await api.uploadWorkspace(env, {});
    assert.equal(upload.files, 2);
    assert.deepEqual(await readFuseFile(remote, '/workspace/src/data.bin'), bytes);
    await assert.rejects(statFusePath(remote, '/workspace/ignored.txt'), { code: 'ENOENT' });
    await writeFuseFile(remote, '/workspace/src/data.bin', new Uint8Array([3, 2, 1]));
    await writeFuseFile(local, '/repo/src/data.bin', new Uint8Array([9, 8, 7]));
    const refused = await api.downloadWorkspace(env, { conflictPolicy: 'refuse' });
    assert.deepEqual(refused.conflicts, [{ path: 'src/data.bin', reason: 'local_modified' }]);
    assert.deepEqual(await readFuseFile(local, '/repo/src/data.bin'), new Uint8Array([9, 8, 7]));
    const overwrite = await api.downloadWorkspace(env, { conflictPolicy: 'overwrite' });
    assert.deepEqual(await readFuseFile(local, '/repo/src/data.bin'), new Uint8Array([3, 2, 1]));
    outcomes.push({ upload, refused, overwrite, archive: Array.from(await readFuseFile(remote, '/stage/workspace.tar')) });
  }
  assert.deepEqual(outcomes[1], outcomes[0]);
});

test('workspace callbacks preserve offset byte views and write Uint8Array archives', async t => {
  const outcomes = [];
  for (const api of [sdk, own]) {
    const local = createMemoryFuseFileSystem(), remote = createMemoryFuseFileSystem();
    const source = new Uint8Array(new Uint8Array([99, 0, 255, 128, 98]).buffer, 1, 3);
    const changed = new Uint8Array(new Uint8Array([99, 3, 2, 1, 98]).buffer, 1, 3), events = [];
    t.after(async () => { await local.destroy(); await remote.destroy(); });
    await mkdirFusePath(local, '/repo');
    await writeFuseFile(local, '/repo/data.bin', source);
    const localEntry = await resolveFusePath(local, '/repo/data.bin');
    const localRead = local.read.bind(local), localWrite = local.write.bind(local), remoteWrite = remote.write.bind(remote);
    local.read = async (ino, fh, offset, size, options) => ino === localEntry.ino ? source.subarray(Number(offset), Number(offset) + size) : localRead(ino, fh, offset, size, options);
    local.write = async (ino, fh, offset, data, options) => { events.push(['download', data.constructor.name, Array.from(data)]); return localWrite(ino, fh, offset, data, options); };
    remote.write = async (ino, fh, offset, data, options) => { events.push([data.length === source.length ? 'upload' : 'archive', data.constructor.name]); return remoteWrite(ino, fh, offset, data, options); };
    const env = { cwd: '/repo', uploadDir: '/stage', workspaceDir: '/workspace', fs: local, remoteFs: remote };
    await api.uploadWorkspace(env, {});
    const remoteEntry = await resolveFusePath(remote, '/workspace/data.bin'), remoteRead = remote.read.bind(remote);
    remote.read = async (ino, fh, offset, size, options) => ino === remoteEntry.ino ? changed.subarray(Number(offset), Number(offset) + size) : remoteRead(ino, fh, offset, size, options);
    await api.downloadWorkspace(env, { conflictPolicy: 'overwrite' });
    assert.deepEqual(await readFuseFile(local, '/repo/data.bin'), changed);
    assert.deepEqual(Array.from(new Uint8Array(source.buffer)), [99, 0, 255, 128, 98]);
    assert.deepEqual(Array.from(new Uint8Array(changed.buffer)), [99, 3, 2, 1, 98]);
    await localEntry.forget(); await remoteEntry.forget();
    outcomes.push(events);
  }
  assert.deepEqual(outcomes[1], outcomes[0]);
  assert.deepEqual(outcomes[0], [['archive', 'Uint8Array'], ['upload', 'Uint8Array'], ['download', 'Uint8Array', [3, 2, 1]]]);
});

test('native and SDK reject symbolic links and propagate failed metadata checks', async t => {
  for (const api of [sdk, own]) {
    {
      const { remote, env } = await fixture(t);
      await symlinkFusePath(remote, '/outside', '/workspace/link');
      await assert.rejects(api.downloadWorkspace(env, { conflictPolicy: 'overwrite' }), { message: 'Workspace download must not follow symbolic links.' });
    }
    {
      const { local, remote, env } = await fixture(t);
      await mkdirFusePath(local, '/escape'); await mkdirFusePath(local, '/repo/linked');
      await symlinkFusePath(local, '/escape', '/repo/linked/path');
      await mkdirFusePath(remote, '/workspace/linked/path', { recursive: true });
      await writeFuseFile(remote, '/workspace/linked/path/file', encoder.encode('remote'));
      await assert.rejects(api.downloadWorkspace(env, { conflictPolicy: 'overwrite' }), { message: 'Workspace download must remain inside the local workspace.' });
      assert.deepEqual(await readFuseDirectory(local, '/escape'), []);
    }
    {
      const { env } = await fixture(t), failure = new Error('metadata unavailable');
      env.fs = { ...env.fs, async lookup() { throw failure; } };
      await assert.rejects(api.downloadWorkspace(env, { conflictPolicy: 'overwrite' }), error => error === failure);
    }
  }
});

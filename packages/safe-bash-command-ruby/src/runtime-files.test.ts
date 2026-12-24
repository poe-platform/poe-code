import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { memfs } from 'memfs';
import { Directory, OpenDirectory, wasi } from '@bjorn3/browser_wasi_shim';
import { runtimeDirectory } from './runtime-files.js';

test('bundled library metadata does not read contents; requested bytes load once per invocation', async t => {
  const memory = memfs({
    '/runtime/ruby/used.rb': 'puts 42',
    '/runtime/ruby/unused.rb': 'unused library',
  }).fs;
  t.mock.method(fs.promises, 'readdir', memory.promises.readdir.bind(memory.promises));
  const asyncReads = t.mock.method(fs.promises, 'readFile', memory.promises.readFile.bind(memory.promises));
  t.mock.method(fs, 'readdirSync', memory.readdirSync.bind(memory));
  t.mock.method(fs, 'statSync', memory.statSync.bind(memory));
  const reads = t.mock.method(fs, 'readFileSync', memory.readFileSync.bind(memory));
  const root = new OpenDirectory(new Directory(await runtimeDirectory(new URL('file:///runtime/'))));
  assert.equal(asyncReads.mock.callCount() + reads.mock.callCount(), 0);
  assert.equal(root.path_filestat_get(0, 'ruby/used.rb').filestat!.size, 7n);
  assert.equal(root.path_filestat_get(0, 'ruby/missing.rb').ret, wasi.ERRNO_NOENT);
  assert.equal(root.path_open(0, '../outside', 0, 2n, 0n, 0).ret, wasi.ERRNO_NOTCAPABLE);
  const directory = root.path_open(0, 'ruby', wasi.OFLAGS_DIRECTORY, 0n, 0n, 0).fd_obj!;
  assert.equal(new TextDecoder().decode(directory.fd_readdir_single(2n).dirent!.dir_name), 'unused.rb');
  assert.equal(asyncReads.mock.callCount() + reads.mock.callCount(), 0);
  const first = root.path_open(0, 'ruby/used.rb', 0, 2n, 0n, 0).fd_obj!;
  assert.equal(new TextDecoder().decode(first.fd_read(4).data!), 'puts');
  const second = root.path_open(0, 'ruby/used.rb', 0, 2n, 0n, 0).fd_obj!;
  const bytes = second.fd_pread(7, 0n).data!;
  assert.equal(new TextDecoder().decode(bytes), 'puts 42');
  bytes.fill(0);
  assert.equal(new TextDecoder().decode(second.fd_read(7).data!), 'puts 42');
  assert.equal(first.fd_tell().offset, 4n);
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(second.fd_write(Uint8Array.of(0)).ret, wasi.ERRNO_BADF);
  const next = new OpenDirectory(new Directory(await runtimeDirectory(new URL('file:///runtime/'))));
  next.path_open(0, 'ruby/used.rb', 0, 2n, 0n, 0).fd_obj!.fd_read(1);
  assert.equal(reads.mock.callCount(), 2);
});

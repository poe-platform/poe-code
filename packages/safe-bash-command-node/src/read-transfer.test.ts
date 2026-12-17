import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(fs: FuseFileSystem, source: string, options?: NodeCommandsOptions) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand(options).execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(Uint8Array.of(0, 255, 128)),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test('file reads transfer exact binary views without numeric JSON across supported APIs', async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Uint8Array.from({ length: 65537 }, (_, i) => (i * 37 + 17) % 256);
    await writeFuseFile(fs, '/input', bytes);
    await writeFuseFile(fs, '/empty', new Uint8Array());
    const read = fs.read.bind(fs);
    t.mock.method(fs, 'read', async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      const storage = new Uint8Array(bytes.length + 19).fill(254);
      storage.set(bytes, 7);
      return storage.subarray(7, 7 + bytes.length);
    });
    const result = await run(fs, `
      const fs = require('fs');
      const parse = JSON.parse;
      JSON.parse = function(text, ...args) {
        if (text.length > 1024) throw new Error('numeric JSON read');
        return parse(text, ...args);
      };
      function check(bytes, start = 0, length = 65537) {
        if (!Buffer.isBuffer(bytes) || bytes.length !== length) throw new Error('wrong buffer');
        for (let i = 0; i < length; i++) {
          if (bytes[i] !== ((i + start) * 37 + 17) % 256) throw new Error('wrong byte ' + i);
        }
      }
      check(fs.readFileSync('/input'));
      check(await fs.promises.readFile('/input'));
      check(await new Promise((resolve, reject) => fs.readFile('/input', (e, b) => e ? reject(e) : resolve(b))));
      const fd = fs.openSync('/input');
      const storage = Buffer.alloc(25, 254);
      const view = new DataView(storage.buffer, storage.byteOffset + 5, 15);
      if (fs.readSync(fd, view, 3, 7, 2) !== 7) throw new Error('wrong count');
      check(storage.subarray(8, 15), 2, 7);
      for (let i = 0; i < storage.length; i++) {
        if ((i < 8 || i >= 15) && storage[i] !== 254) throw new Error('view boundary');
      }
      check(fs.readFileSync(fd));
      if (fs.readFileSync(fd).length) throw new Error('expected EOF');
      fs.closeSync(fd);
      const handle = await fs.promises.open('/input');
      check(await handle.readFile());
      await handle.close();
      let offset = 0;
      for await (const chunk of fs.createReadStream('/input')) {
        check(chunk, offset, chunk.length); offset += chunk.length;
      }
      if (offset !== 65537 || fs.readFileSync('/empty').length) throw new Error('wrong length');
      if (fs.readFileSync(0).join(',') !== '0,255,128') throw new Error('stdin bytes');
      for (const [path, code] of [['/missing', 'ENOENT'], [fd, 'EBADF']]) {
        try { fs.readFileSync(path); throw new Error('missing failure'); }
        catch (e) { if (e.code !== code) throw e; }
      }
      console.log('exact');
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'exact\n');
  } finally { await fs.destroy(); }
});

test('retained binary reads remain charged to the guest memory limit', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', new Uint8Array(1024 * 1024));
    const result = await run(fs, `
      const fs = require('fs'), retained = [];
      try { for (let i = 0; i < 24; i++) retained.push(fs.readFileSync('/input')); } catch {}
      console.log('escaped');
    `, { limits: { memoryBytes: 16 * 1024 * 1024 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /out of memory/i);
  } finally { await fs.destroy(); }
});

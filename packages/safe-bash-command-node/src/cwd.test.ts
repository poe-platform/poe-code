import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';

test('chdir updates file/path/child operations but preserves module roots and parent context', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  await symlinkFusePath(fs, '/work/sub', '/alias');
  await writeFuseFile(fs, '/work/module.cjs', new TextEncoder().encode('module.exports = 42'));
  let stdout = '', stderr = '', childCwd = '';
  const context = {
    command: 'node', args: ['-e', `
      const fs=require('fs'), path=require('path');
      process.chdir('sub');
      fs.writeFileSync('result', 'hello');
      console.log(process.cwd(), path.resolve('result'), require('./module.cjs'), __dirname);
      require('child_process').execFileSync('pwd');
      for(const target of ['/missing', 'result', '']) {
        try {process.chdir(target);} catch(e) {console.log(e.code, process.cwd());}
      }
      process.chdir('..'); console.log(process.cwd());
      process.chdir('/alias/..'); console.log(process.cwd());
      process.chdir('/alias'); console.log(process.cwd());
      process.chdir('..'); console.log(process.cwd());
    `], fs, cwd: '/work', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    invoke: async (_command: string, _args: readonly string[], options?: {cwd?: string}) => {
      childCwd = options?.cwd ?? ''; return { exitCode: 0 };
    },
  };
  try {
    const result = await createNodeCommand().execute(context);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, '/work/sub /work/sub/result 42 /work\nENOENT /work/sub\nENOTDIR /work/sub\nENOENT /work/sub\n/work\n/work\n/work/sub\n/work\n');
    assert.equal(childCwd, '/work/sub');
    assert.equal(context.cwd, '/work');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/sub/result')), 'hello');
  } finally { await fs.destroy(); }
});

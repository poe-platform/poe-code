import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { Shell, xanCommands } from '../src/index.js';

test('bundled Xan preserves upstream join order through the public Shell', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(xanCommands());
  try {
    await writeFuseFile(fs, '/left.csv', new TextEncoder().encode('key,left\nb,B\na,A1\na,A2\nx,X\n'));
    await writeFuseFile(fs, '/right.csv', new TextEncoder().encode('key,right\na,R1\nb,R2\na,R3\ny,Y\n'));
    for (const [flag, expected] of [
      ['', 'key,left,right\na,A1,R1\na,A2,R1\nb,B,R2\na,A1,R3\na,A2,R3\n'],
      ['--right', 'left,key,right\nA1,a,R1\nA2,a,R1\nB,b,R2\nA1,a,R3\nA2,a,R3\n,y,Y\n'],
      ['--full', 'key,left,key,right\na,A1,a,R1\na,A2,a,R1\nb,B,b,R2\na,A1,a,R3\na,A2,a,R3\n,,y,Y\nx,X,,\n'],
    ]) {
      const result = await shell.exec(`xan join ${flag} key left.csv key right.csv`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, '']);
    }
    const first = await shell.exec('xan join key left.csv key right.csv | xan head -l 1');
    assert.deepEqual([first.exitCode, first.stdout, first.stderr], [0, 'key,left,right\na,A1,R1\n', '']);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

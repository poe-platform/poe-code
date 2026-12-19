import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node writes buffer options without advancing the positioned handle cursor', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, '/data', new TextEncoder().encode('......'));
  const result = await shell.exec(`node --input-type=module -e '
    const fs=require("fs"),handle=await fs.promises.open("/data","r+");
    try {
      const buffer=Buffer.from("0ABC1");
      const result=await handle.write(buffer,{offset:1,length:3,position:2});
      console.log(result.bytesWritten,result.buffer===buffer);
      await handle.write("Z");
    } finally { await handle.close(); }
  '`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '3 true\n');
  assert.equal(result.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/data')), 'Z.ABC.');
});

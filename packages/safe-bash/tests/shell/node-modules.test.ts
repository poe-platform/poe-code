import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, dirname } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('the bundled Node command resolves virtual CommonJS and ES module packages', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  try {
    const files = {
      '/app/package.json': '{"type":"module","imports":{"#value":"./value.js"}}',
      '/app/value.js': 'export default 42;',
      '/app/data.json': '{"value":42}',
      '/app/node_modules/example/package.json': '{"exports":{"require":"./index.cjs","import":"./index.mjs"}}',
      '/app/node_modules/example/index.cjs': 'module.exports=require("../../data");',
      '/app/node_modules/example/index.mjs': 'export {default} from "../../value.js";',
      '/app/main.cjs': `
        const value = require('example');
        const id = require.resolve('example');
        if (require.cache[id].exports !== value) throw new Error('cache mismatch');
        require('fs').writeFileSync('/result', String(value.value));
        console.log(value.value);
      `,
      '/app/main.js': `import value from '#value'; import dependency from 'example'; console.log(value, dependency);`,
    };
    for (const [filename, source] of Object.entries(files)) {
      await mkdirFusePath(fs, dirname(filename), { recursive: true });
      await writeFuseFile(fs, filename, new TextEncoder().encode(source));
    }
    const cjs = await shell.exec('node /app/main.cjs');
    assert.equal(cjs.exitCode, 0, cjs.stderr);
    assert.equal(cjs.stdout, '42\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), '42');
    const esm = await shell.exec('node /app/main.js');
    assert.equal(esm.exitCode, 0, esm.stderr);
    assert.equal(esm.stdout, '42 42\n');
  } finally { await shell.dispose(); await fs.destroy(); }
});

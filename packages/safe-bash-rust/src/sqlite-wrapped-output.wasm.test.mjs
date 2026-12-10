import assert from 'node:assert/strict';
import test from 'node:test';
import cases from '../../safe-bash-command-sqlite3/src/wrapped-output-cases.json' with {type: 'json'};
import {RustWasmBash} from './index.js';

for (const runtime of ['TypeScript', 'Rust']) test(`${runtime} sqlite3 wraps aligned output`, async () => {
  let shell;
  if (runtime === 'Rust') shell = new RustWasmBash({cwd: '/', forceNative: true});
  else {
    const {Shell, createMemoryFuseFileSystem} = await import('@poe-platform/safe-bash/core');
    const {sqlite3Commands} = await import('@poe-platform/safe-bash/commands/sqlite3');
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(sqlite3Commands());
  }
  try {
    for (const item of cases) {
      const result = await shell.exec('sqlite3 :memory:', {stdin: item.stdin});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ''], item.name);
    }
    if (runtime === 'Rust') assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

import assert from 'node:assert/strict';
import test from 'node:test';
import cases from '../../safe-bash-command-sqlite3/src/wrapped-output-cases.json' with {type: 'json'};
import {RustWasmBash} from './index.js';

test(`Rust sqlite3 wraps aligned output`, async () => {
  const shell = new RustWasmBash({cwd: '/', forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec('sqlite3 :memory:', {stdin: item.stdin});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ''], item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

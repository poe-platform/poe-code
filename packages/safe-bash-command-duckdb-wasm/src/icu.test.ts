import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createDuckdbCommand } from '../dist/index.js';

// Recorded DuckDB 1.5.4 native results. Each case starts a fresh offline worker
// and empty SafeFS; no installed extensions or native reference tool are needed.
for (const [sql, stdout] of [
  ['SELECT current_date IS NOT NULL AS value', 'true\n'],
  ["SELECT 'ä' COLLATE de < 'z' AS value", 'true\n'],
  ['LOAD icu; SELECT current_date IS NOT NULL AS value', 'true\n'],
  ['SELECT today() IS NOT NULL, current_localtime() IS NOT NULL, current_localtimestamp() IS NOT NULL, get_current_time() IS NOT NULL', 'true,true,true,true\n'],
  ["SET TimeZone='America/New_York'; SELECT CAST(TIMESTAMPTZ '2024-01-15 12:00:00+00' AS VARCHAR), CAST(TIMESTAMPTZ '2024-07-15 12:00:00+00' AS VARCHAR)", '2024-01-15 07:00:00-05,2024-07-15 08:00:00-04\n'],
  ["SELECT current_setting('autoinstall_known_extensions'), current_setting('autoload_known_extensions')", 'false,false\n'],
] as const) {
  test(`offline ICU: ${sql}`, async () => {
    const fs = createMemoryFuseFileSystem(), output: Uint8Array[] = [], errors: Uint8Array[] = [];
    try {
      const result = await createDuckdbCommand().execute({ command: 'duckdb', args: ['-csv', '-noheader', '-c', sql],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), '');
      assert.equal(Buffer.concat(output).toString(), stdout);
    } finally { await fs.destroy(); }
  });
}

test('interrupts ICU collation work on caller budget exhaustion and releases memory', async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error('ICU budget exhausted');
  let ready = false, checks = 0, reserved = 0;
  try {
    await assert.rejects(async () => createDuckdbCommand().execute({ command: 'duckdb',
      args: ['-c', "SELECT 'ready'", '-c', "SELECT sum(length(icu_sort_key(i::VARCHAR, 'de'))) FROM range(1000000000) t(i)"],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { if (new TextDecoder().decode(bytes).includes('ready')) ready = true; } },
      stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      checkBudget() { if (ready && ++checks > 20) throw reason; },
    }), error => error === reason);
    assert.ok(ready);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});

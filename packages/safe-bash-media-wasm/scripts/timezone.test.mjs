import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { loadMediaAssets, mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { nativeBuild } from './native-build.mjs';

test('compiled C localtime and mktime preserve seasonal DST and repeated local hours', async t => {
  const build = await nativeBuild('media-timezone-test');
  t.after(() => rm(build.root, { recursive: true, force: true }));
  build.run(build.compiler, [fileURLToPath(new URL('./fixtures/timezone.c', import.meta.url)),
    '--js-library', fileURLToPath(new URL('./timezone.jslib', import.meta.url)),
    '-O2', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
    '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
    '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152',
    '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV',
    '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1', '-o', join(build.root, 'timezone.cjs')]);
  const runtime = await loadMediaAssets(pathToFileURL(build.root + '/'), 'timezone');
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Each row is [instant, DST flag, UTC offset, instant chosen without a DST flag].
  const newYork = [
    [1730611800, 1, -14400, 1730611800], [1730615400, 0, -18000, 1730611800],
    [1705320000, 0, -18000, 1705320000], [1721044800, 1, -14400, 1721044800],
  ];
  const cases = [
    ['America/New_York', newYork],
    ['EST5EDT,M3.2.0,M11.1.0', newYork],
    ['Europe/Warsaw', [[1729989000, 1, 7200, 1729989000], [1729992600, 0, 3600, 1729989000]]],
    ['Europe/Dublin', [[1729989000, 1, 3600, 1729989000], [1729992600, 0, 0, 1729989000]]],
    ['Australia/Lord_Howe', [[1712414700, 1, 39600, 1712414700], [1712416500, 0, 37800, 1712414700]]],
    ['Pacific/Chatham', [[1712410200, 1, 49500, 1712410200], [1712413800, 0, 45900, 1712410200]]],
    // Positive-DST Casablanca profile: +00 standard, +01 daylight. January
    // and July agree, but the spring suspension must still clear tm_isdst.
    ['Africa/Casablanca', [
      [1704067200, 1, 3600, 1704067200],
      [1710035999, 1, 3600, 1710035999], [1710036000, 0, 0, 1710032400],
      [1711929600, 0, 0, 1711929600],
      [1713059999, 0, 0, 1713059999], [1713060000, 1, 3600, 1713060000],
      [1719792000, 1, 3600, 1719792000],
    ]],
    // Explicit negative DST: the later occurrence is the one with DST set.
    ['IST-1GMT0,M10.5.0,M3.5.0/1', [[1729989000, 0, 3600, 1729989000], [1729992600, 1, 0, 1729989000]]],
    ['UTC', [[1730611800, 0, 0, 1730611800], [1730615400, 0, 0, 1730615400]]],
    ['<+0545>-5:45', [[1704067200, 0, 20700, 1704067200]]],
  ];
  for (const [zone, rows] of cases) await t.test(zone, async () => {
    let stdout = '', stderr = '', reserved = 0;
    const env = { TZ: zone };
    const result = await runMediaWasm({ command: 'timezone', args: rows.map(row => String(row[0])),
      cwd: '/', env, fs, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }, runtime, mediaWasmLimits());
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(reserved, 0);
    assert.deepEqual(env, { TZ: zone });
    assert.deepEqual(stdout.trim().split('\n').map(line => JSON.parse(line)),
      rows.map(([instant, dst, offset, unknown]) => [instant, dst, offset, instant, dst, offset, unknown, instant,
        new Date((instant + offset) * 1000).toISOString().slice(0, 19),
        Number(rows.some(row => row[1] > 0))]));
  });
});

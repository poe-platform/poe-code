import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

before(() => preloadJqWasm(new URL('../dist/runtime/', import.meta.url)));

// Python datetime/zoneinfo expectations: start, end and both sides of each
// repeated interval, including half-hour and two-hour reversals and fixed zones.
const cases = [
  ['America/New_York', 1730610000, '2024-11-03 01:00:00 -0400', '2024-11-03 01:00:00 -0400'],
  ['America/New_York', 1730613599, '2024-11-03 01:59:59 -0400', '2024-11-03 01:59:59 -0400'],
  ['America/New_York', 1730613600, '2024-11-03 01:00:00 -0500', '2024-11-03 01:00:00 -0400'],
  ['America/New_York', 1730617199, '2024-11-03 01:59:59 -0500', '2024-11-03 01:59:59 -0400'],
  ['America/New_York', 1730617200, '2024-11-03 02:00:00 -0500', '2024-11-03 02:00:00 -0500'],
  ['Europe/Dublin', 1729987200, '2024-10-27 01:00:00 +0100', '2024-10-27 01:00:00 +0100'],
  ['Europe/Dublin', 1729990799, '2024-10-27 01:59:59 +0100', '2024-10-27 01:59:59 +0100'],
  ['Europe/Dublin', 1729990800, '2024-10-27 01:00:00 +0000', '2024-10-27 01:00:00 +0100'],
  ['Europe/Dublin', 1729994399, '2024-10-27 01:59:59 +0000', '2024-10-27 01:59:59 +0100'],
  ['Europe/Dublin', 1729994400, '2024-10-27 02:00:00 +0000', '2024-10-27 02:00:00 +0000'],
  ['Australia/Lord_Howe', 1712413800, '2024-04-07 01:30:00 +1100', '2024-04-07 01:30:00 +1100'],
  ['Australia/Lord_Howe', 1712415599, '2024-04-07 01:59:59 +1100', '2024-04-07 01:59:59 +1100'],
  ['Australia/Lord_Howe', 1712415600, '2024-04-07 01:30:00 +1030', '2024-04-07 01:30:00 +1100'],
  ['Australia/Lord_Howe', 1712417399, '2024-04-07 01:59:59 +1030', '2024-04-07 01:59:59 +1100'],
  ['Australia/Lord_Howe', 1712417400, '2024-04-07 02:00:00 +1030', '2024-04-07 02:00:00 +1030'],
  ['Antarctica/Troll', 1729983600, '2024-10-27 01:00:00 +0200', '2024-10-27 01:00:00 +0200'],
  ['Antarctica/Troll', 1729990799, '2024-10-27 02:59:59 +0200', '2024-10-27 02:59:59 +0200'],
  ['Antarctica/Troll', 1729990800, '2024-10-27 01:00:00 +0000', '2024-10-27 01:00:00 +0200'],
  ['Antarctica/Troll', 1729997999, '2024-10-27 02:59:59 +0000', '2024-10-27 02:59:59 +0200'],
  ['Antarctica/Troll', 1729998000, '2024-10-27 03:00:00 +0000', '2024-10-27 03:00:00 +0000'],
  ['UTC', 1730610000, '2024-11-03 05:00:00 +0000', '2024-11-03 05:00:00 +0000'],
  ['UTC', 1730613599, '2024-11-03 05:59:59 +0000', '2024-11-03 05:59:59 +0000'],
  ['UTC', 1730613600, '2024-11-03 06:00:00 +0000', '2024-11-03 06:00:00 +0000'],
  ['UTC', 1730617199, '2024-11-03 06:59:59 +0000', '2024-11-03 06:59:59 +0000'],
  ['UTC', 1730617200, '2024-11-03 07:00:00 +0000', '2024-11-03 07:00:00 +0000'],
  ['Etc/GMT-9', 1730610000, '2024-11-03 14:00:00 +0900', '2024-11-03 14:00:00 +0900'],
  ['Etc/GMT-9', 1730613599, '2024-11-03 14:59:59 +0900', '2024-11-03 14:59:59 +0900'],
  ['Etc/GMT-9', 1730613600, '2024-11-03 15:00:00 +0900', '2024-11-03 15:00:00 +0900'],
  ['Etc/GMT-9', 1730617199, '2024-11-03 15:59:59 +0900', '2024-11-03 15:59:59 +0900'],
  ['Etc/GMT-9', 1730617200, '2024-11-03 16:00:00 +0900', '2024-11-03 16:00:00 +0900'],
] as const;

for (const [TZ, time, numeric, array] of cases) {
  test(`jq preserves the instant at ${time} in ${TZ}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '', reserved = 0;
    try {
      const result = await createJqCommand().execute({
        command: 'jq',
        args: ['-nc', `${time} | [strflocaltime("%F %T %z"), (localtime | strflocaltime("%F %T %z")), (gmtime | mktime)]`],
        fs, cwd: '/', env: { TZ }, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), [numeric, array, time]);
    } finally {
      await fs.destroy();
      assert.equal(reserved, 0);
    }
  });
}

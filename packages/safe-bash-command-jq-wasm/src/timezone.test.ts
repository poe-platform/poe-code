import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

before(() => preloadJqWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded jq 1.8.2 results; these tests do not need a native jq installation.
const dates = [
  { time: 0, utc: [1970, 0, 1, 0, 0, 0, 4, 0], east: [1970, 0, 1, 9, 0, 0, 4, 0], west: [1969, 11, 31, 19, 0, 0, 3, 364], ny: [1969, 11, 31, 19, 0, 0, 3, 364] },
  { time: 1704067200, utc: [2024, 0, 1, 0, 0, 0, 1, 0], east: [2024, 0, 1, 9, 0, 0, 1, 0], west: [2023, 11, 31, 19, 0, 0, 0, 364], ny: [2023, 11, 31, 19, 0, 0, 0, 364] },
  { time: 1719792000, utc: [2024, 6, 1, 0, 0, 0, 1, 182], east: [2024, 6, 1, 9, 0, 0, 1, 182], west: [2024, 5, 30, 19, 0, 0, 0, 181], ny: [2024, 5, 30, 20, 0, 0, 0, 181] },
];

test('jq local dates use each command TZ independently of the host and concurrent commands', async () => {
  const command = createJqCommand();
  await Promise.all(['UTC', 'JST-9', 'EST5', 'Asia/Tokyo', 'America/New_York', 'EST5EDT,M3.2.0/2,M11.1.0/2'].map(async TZ => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      for (const date of dates) {
        let stdout = '', stderr = '';
        const result = await command.execute({ command: 'jq',
          args: ['-nc', `${date.time} | [localtime, strflocaltime("%H:%M %z"), (localtime | strflocaltime("%H:%M %z")), gmtime, strftime("%H:%M %z"), (gmtime | mktime), $ENV.TZ]`],
          fs, cwd: '/', env: { TZ }, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
          stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(reserved, 0);
        const local = TZ === 'UTC' ? date.utc : TZ === 'EST5' ? date.west : (TZ === 'America/New_York' || TZ.startsWith('EST5EDT,')) ? date.ny : date.east;
        const formatted = TZ === 'UTC' ? '00:00 +0000' : TZ === 'EST5' ? '19:00 -0500'
          : (TZ === 'America/New_York' || TZ.startsWith('EST5EDT,')) ? (date.time === 1719792000 ? '20:00 -0400' : '19:00 -0500') : '09:00 +0900';
        assert.deepEqual(JSON.parse(stdout), [local, formatted, formatted, date.utc, '00:00 +0000', date.time, TZ], `${TZ} at ${date.time}`);
      }
    } finally { await fs.destroy(); }
  }));
});

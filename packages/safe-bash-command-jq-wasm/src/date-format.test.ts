import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

const hostTimezone = process.env.TZ;
before(async () => {
  process.env.TZ = 'UTC';
  await preloadJqWasm(new URL('../dist/runtime/', import.meta.url));
});
after(() => {
  if (hostTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = hostTimezone;
});

for (const builtin of ['strftime', 'strflocaltime']) {
  for (const input of ['0', '[1970,0,1,0,0,0,4,0]']) {
    for (const [format, expected] of [
      ['%Z', /^(GMT|UTC)$/],
      ['zone=%Z', /^zone=(GMT|UTC)$/],
      ['%Y-%m-%d %H:%M:%S %z %Z', /^1970-01-01 00:00:00 \+0000 (GMT|UTC)$/],
      ['%H:%M %z', /^00:00 \+0000$/],
      ['literal', /^literal$/],
      ['%%Z', /^%Z$/],
    ] as const) test(`jq ${input} | ${builtin}(${JSON.stringify(format)})`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = '', stderr = '', reserved = 0;
      try {
        const result = await createJqCommand().execute({
          command: 'jq', args: ['-nc', `${input} | ${builtin}(${JSON.stringify(format)})`],
          fs, cwd: '/', env: { TZ: 'UTC' }, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
          stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
          stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.match(JSON.parse(stdout), expected);
      } finally {
        await fs.destroy();
        assert.equal(reserved, 0);
      }
    });
  }
}

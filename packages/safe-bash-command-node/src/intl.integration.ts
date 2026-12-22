import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../safe-bash/src/shell/shell.js';
import { nodeCommands } from './commands/node/index.js';

test('public nodeCommands formats the repeated DST hour through Shell', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -e 'const fmt = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {timeZone:"America/New_York", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", hourCycle:"h23"}); for (const iso of ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"]) { const parts = Object.fromEntries(fmt.formatToParts(new Date(iso)).map(p => [p.type, p.value])); console.log(["year", "month", "day", "hour"].map(key => key + "=" + parts[key]).join(" ")); }'`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'year=2026 month=11 day=01 hour=01\nyear=2026 month=11 day=01 hour=01\n');
});

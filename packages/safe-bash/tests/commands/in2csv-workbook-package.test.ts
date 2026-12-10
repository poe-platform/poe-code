import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from 'node:test';
import assert from 'node:assert/strict';
import { utf8Codec } from 'safe-bash-command-csvkit';
import reference from '../../../../docs/csvkit/in2csv-workbook-package-reference.json' with { type: 'json' };
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { csvkitCommands, type CsvkitCommandsOptions } from '../../src/commands/csvkit/index.js';

const options: CsvkitCommandsOptions = {
  codecs: [utf8Codec], locale: { profile: 'C', timezone: 'UTC', formatNumber: () => '' },
  clock: { now: () => 0 }, terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 }
};
for (const item of reference.cases) test(`actual Shell OOXML package ${item.argv.join(' ')}`, async () => {
  const fs = createMemoryFuseFileSystem(); const filename = `${item.name}.xlsx`;
  const bytes = Uint8Array.from(Buffer.from(reference.binary[item.name as keyof typeof reference.binary], 'base64'));
  await writeFuseFile(fs, '/' + filename, bytes);
  const shell = new Shell({ fs: fs }).use(csvkitCommands(options));
  try {
    const result = await shell.exec(`in2csv ${item.argv.join(' ')}`);
    const effects: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, '/')) if (Buffer.from(entry.name).toString().endsWith('.csv')) effects[Buffer.from(entry.name).toString()] = Buffer.from(await readFuseFile(fs, '/' + Buffer.from(entry.name).toString())).toString('base64');
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode, effects }, {
      stdout: item.stdout, stderr: item.stderr, status: item.status, effects: item.effects
    });
    assert.deepEqual(await readFuseFile(fs, '/' + filename), bytes);
  } finally { await shell.dispose(); }
});

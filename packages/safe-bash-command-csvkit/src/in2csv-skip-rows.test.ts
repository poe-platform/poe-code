import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createCsvkitCommands } from './command.js';
import cases from './fixtures/xlsx-skip.json' with { type: 'json' };

// csvkit 2.2.0 / agate-excel 0.4.2 / agate 1.14.2 / openpyxl 3.1.5:
// read-only iteration past EOF supplies neither a header nor data rows.
const bytes = readFileSync(new URL('../../safe-bash-rust/tests/fixtures/skip-rows.xlsx', import.meta.url));
const command = createCsvkitCommands().find(command => command.name === 'in2csv')!;

for (const item of cases) test(`XLSX rows ${item.args.join(' ')}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input.xlsx', bytes);
  const argumentValues = createCommandArguments([...item.args, '/input.xlsx']);
  let stdout = '', stderr = '';
  const result = await command.execute({
    command: 'in2csv', args: argumentValues.args, argumentValues, cwd: '/', env: {}, fs,
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: item.stdout, stderr: '' });
  expect(Buffer.from(await readFuseFile(fs, '/input.xlsx'))).toEqual(bytes);
});

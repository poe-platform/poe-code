import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createPopplerCommand, preloadPopplerWasm } from './index.js';

before(() => preloadPopplerWasm(new URL('../dist/runtime/', import.meta.url)));

function document(date: string) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    `<< /CreationDate (${date}) /ModDate (${date}) >>`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

// Civil times recorded with native Poppler 26.12.0 and LC_ALL=C.UTF-8.
// The Wasm libc uses portable UTC offsets instead of native zone abbreviations.
const zones = [
  ['America/New_York', 'Sun Jan  4 19:00:00 2026', 'Sat Jul  4 20:00:00 2026', 'UTC-0500', 'UTC-0400'],
  ['Europe/Warsaw', 'Mon Jan  5 01:00:00 2026', 'Sun Jul  5 02:00:00 2026', 'UTC+0100', 'UTC+0200'],
  ['Asia/Kolkata', 'Mon Jan  5 05:30:00 2026', 'Sun Jul  5 05:30:00 2026', 'UTC+0530', 'UTC+0530'],
  ['UTC', 'Mon Jan  5 00:00:00 2026', 'Sun Jul  5 00:00:00 2026', 'UTC+0000', 'UTC+0000'],
  ['UTC0', 'Mon Jan  5 00:00:00 2026', 'Sun Jul  5 00:00:00 2026', 'UTC+0000', 'UTC+0000'],
] as const;

test('pdfinfo honors changing command TZ and preserves ISO/raw dates and source bytes', async () => {
  const hostZone = process.env.TZ;
  const hostOffset = new Date(2026, 0, 5).getTimezoneOffset();
  const command = createPopplerCommand('pdfinfo');
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [month, season] of [['01', 0], ['07', 1]] as const) {
      const raw = `D:2026${month}05000000Z`, iso = `2026-${month}-05T00:00:00Z`;
      const bytes = document(raw);
      await writeFuseFile(fs, '/input.pdf', bytes);
      for (const [TZ, winter, summer, winterZone, summerZone] of zones) {
        for (const flags of [[], ['-isodates'], ['-rawdates']]) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await command.execute({ command: command.name, args: [...flags, '/input.pdf'],
            fs, cwd: '/', env: { LC_ALL: 'C.UTF-8', TZ }, stdin: toByteSource(''),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
          assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
          assert.equal(Buffer.concat(stderr).length, 0);
          const dates = Buffer.concat(stdout).toString().split('\n').filter(line => /^(CreationDate|ModDate):/.test(line));
          const expected = flags[0] === '-isodates' ? iso : flags[0] === '-rawdates' ? raw
            : season === 0 ? `${winter} ${winterZone}` : `${summer} ${summerZone}`;
          assert.deepEqual(dates, [`CreationDate:    ${expected}`, `ModDate:         ${expected}`], `${TZ} ${raw} ${flags}`);
          assert.deepEqual(await readFuseFile(fs, '/input.pdf'), bytes);
          assert.equal(process.env.TZ, hostZone);
          assert.equal(new Date(2026, 0, 5).getTimezoneOffset(), hostOffset);
        }
      }
    }
  } finally { await fs.destroy(); }
});

test('command timezones remain independent of a Warsaw host', () => {
  if (process.env.TZ === 'Europe/Warsaw') return;
  // Set the child's startup environment without ever changing the parent TZ.
  const env: NodeJS.ProcessEnv = { ...process.env, TZ: 'Europe/Warsaw' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    ...(process.versions.bun ? ['test'] : ['--import', 'tsx', '--test']), fileURLToPath(import.meta.url),
  ], { env, encoding: 'utf8', timeout: 120000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';
import test from 'node:test';

// Recorded Tesseract list progress; a subprocess also catches native fd 2 writes.
test('image lists report zero-based virtual filenames only on command stderr', () => {
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { readFile } from 'node:fs/promises';
    import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
    import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
    import { createTesseractCommand } from './src/index.ts';
    const fs = createMemoryFuseFileSystem();
    try {
      const image = await readFile('../tesseract-rust/tests/fixtures/english.png');
      await writeFuseFile(fs, '/scan.png', image);
      await writeFuseFile(fs, '/lábel.png', image);
      const results = [];
      for (const [input, list, dpi] of [
        ['pages.txt', 'scan.png\\nscan.png\\n', ['--dpi', '300']],
        ['stdin', './lábel.png\\r\\nscan.png\\r\\n', ['--dpi', '300']],
        ['scan.png', '', ['--dpi', '300']],
      ]) {
        await writeFuseFile(fs, '/pages.txt', new TextEncoder().encode(list));
        let stdout = '', stderr = '';
        const result = await createTesseractCommand().execute({
          command: 'tesseract', args: [input, 'stdout', ...dpi],
          fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(list),
          stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
          stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
        });
        results.push({ ...result, stdout, stderr });
      }
      process.stdout.write(JSON.stringify(results));
    } finally { await fs.destroy(); }
  `], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  const page = 'HELLO WORLD 12345\n';
  assert.deepEqual(JSON.parse(child.stdout), [
    { exitCode: 0, stdout: `${page}\f${page}`, stderr: 'Page 0 : scan.png\nPage 1 : scan.png\n' },
    { exitCode: 0, stdout: `${page}\f${page}`, stderr: 'Page 0 : ./lábel.png\nPage 1 : scan.png\n' },
    { exitCode: 0, stdout: page, stderr: '' },
  ]);
});

for (const limit of [17, 35, 37]) test(`list progress shares the ${limit}-byte output allowance with OCR`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/scan.png', await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url)));
    let stderr = '';
    const result = await createTesseractCommand({ limits: { maxOutputBytes: limit } }).execute({
      command: 'tesseract', args: ['stdin', 'stdout', '--dpi', '300'],
      fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource('scan.png\nscan.png\n'),
      stdout: { async write() { assert.fail('output limit must prevent OCR publication'); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, (limit > 17 ? 'Page 0 : scan.png\n' : '')
      + (limit > 36 ? 'Page 1 : scan.png\n' : '') + 'tesseract: OCR output byte limit exceeded\n');
  } finally { await fs.destroy(); }
});

test('cancellation during list progress stops expansion and releases retained memory', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('cancelled after first page');
  let live = 0, stderr = '';
  try {
    await writeFuseFile(fs, '/scan.png', await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url)));
    await assert.rejects(createTesseractCommand().execute({
      command: 'tesseract', args: ['stdin', 'stdout', '--dpi', '300'],
      fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource('scan.png\nmissing.png\n'),
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { async write() { assert.fail('cancelled recognition must not publish'); } },
      stderr: { async write(bytes) {
        assert.ok(live > 0);
        stderr += Buffer.from(bytes).toString();
        controller.abort(reason);
      } },
    }), error => error === reason);
    assert.equal(stderr, 'Page 0 : scan.png\n');
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});

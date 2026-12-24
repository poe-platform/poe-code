import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createMupdfCommand, preloadMupdfWasm, type MupdfCommandsOptions } from './index.js';

before(() => preloadMupdfWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options: MupdfCommandsOptions = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createMupdfCommand(options).execute({ command: 'mutool', args, fs, cwd: '/work', env: {},
    stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('upstream mutool creates, extracts text, renders and cleans a PDF in SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/page.txt', new TextEncoder().encode('%%MediaBox 0 0 200 100\n%%Font F0 Helvetica\nBT /F0 18 Tf 10 50 Td (Hello MuPDF) Tj ET\n'));
    const created = await run(fs, ['create', '-o', 'report.pdf', 'page.txt']);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/work/report.pdf')).subarray(0, 5)), '%PDF-');
    const text = await run(fs, ['draw', '-q', '-F', 'txt', '-o', '-', 'report.pdf']);
    assert.equal(text.exitCode, 0, text.stderr);
    assert.ok(text.stdout.includes('Hello MuPDF'), text.stdout);
    const rendered = await run(fs, ['draw', '-q', '-o', 'page.png', '-r', '36', 'report.pdf']);
    assert.equal(rendered.exitCode, 0, rendered.stderr);
    assert.deepEqual((await readFuseFile(fs, '/work/page.png')).subarray(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
    const cleaned = await run(fs, ['clean', '-gg', 'report.pdf', 'clean.pdf']);
    assert.equal(cleaned.exitCode, 0, cleaned.stderr);
    assert.ok((await readFuseFile(fs, '/work/clean.pdf')).length > 100);
  } finally { await fs.destroy(); }
});

test('invalid documents preserve failure status and output budgets bound extraction', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/bad.pdf', new TextEncoder().encode('not a PDF'));
    const invalid = await run(fs, ['draw', '-F', 'txt', 'bad.pdf']);
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.length > 0);
    const bounded = await run(fs, ['-h'], { limits: { maxOutputBytes: 8 } });
    assert.equal(bounded.exitCode, 1);
    assert.ok(bounded.stderr.includes('output limit exceeded'), bounded.stderr);
  } finally { await fs.destroy(); }
});

test('cancelling output retires the worker and releases its memory reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('stop MuPDF');
  let reserved = 0;
  try {
    await assert.rejects(Promise.resolve(createMupdfCommand().execute({ command: 'mutool', args: ['-h'], fs,
      cwd: '/', env: {}, stdin: toByteSource(''), signal: controller.signal,
      stdout: { async write() { controller.abort(reason); } },
      stderr: { async write() { controller.abort(reason); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    })), error => error === reason);
    assert.equal(reserved, 0);
    await mkdirFusePath(fs, '/work');
    const version = await run(fs, ['-v']);
    assert.equal(version.exitCode, 0, version.stderr);
    assert.ok((version.stdout + version.stderr).includes('1.28.6'));
  } finally { await fs.destroy(); }
});

test('the deadline interrupts CPU-heavy rendering and allows another invocation', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/overdraw.txt', new TextEncoder().encode('%%MediaBox 0 0 2000 2000\n' + '0 0 2000 2000 re f\n'.repeat(5000)));
    const created = await run(fs, ['create', '-o', 'overdraw.pdf', 'overdraw.txt']);
    assert.equal(created.exitCode, 0, created.stderr);
    const limited = await run(fs, ['draw', '-q', '-o', 'overdraw.png', 'overdraw.pdf'], { limits: { timeoutMs: 150 } });
    assert.equal(limited.exitCode, 1);
    assert.ok(limited.stderr.includes('deadline exceeded'), limited.stderr);
    assert.equal((await run(fs, ['-v'])).exitCode, 0);
  } finally { await fs.destroy(); }
});

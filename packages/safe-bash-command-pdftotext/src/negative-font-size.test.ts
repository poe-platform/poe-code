import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, extractPdfToTextBytes, runPdftohtmlCli, runPdftohtmlCliSync } from './index.js';

const original = new Uint8Array(readFileSync(new URL('./fixtures/pdfjs-issue18768.pdf', import.meta.url)));
const positive = original.slice();
const sizeOffset = Buffer.from(original).indexOf('/T -10 Tf');
assert.ok(sizeOffset >= 0);
positive[sizeOffset + 3] = '+'.charCodeAt(0);
const modes = [
  { command: 'pdftotext', flags: ['-layout'], output: '/result.txt' },
  { command: 'pdftohtml', flags: ['-c', '-s', '-noframes', '-i'], output: '/result.html' },
  { command: 'pdftohtml', flags: ['-xml', '-hidden'], output: '/result.xml' },
  { command: 'pdftohtml', flags: ['-noframes', '-i'], output: '/result.html' },
];

for (const font of ['Type3', 'Helvetica']) for (const { command, flags, output } of modes) for (const control of ['negative', 'positive', 'first-six']) {
  test(`${command} ${flags} completes for ${control} ${font} sizes`, async () => {
    const input = (control === 'positive' ? positive : original).slice();
    if (font === 'Helvetica') input[sizeOffset + 1] = 'H'.charCodeAt(0);
    const args = [...flags, '-f', control === 'first-six' ? '1' : '7', '-l', control === 'first-six' ? '6' : '7', '/input.pdf', output];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input.pdf', input);
    const carrier = createCommandArguments(args);
    const result = await (command === 'pdftotext' ? createPdftotextCommand() : createPdftohtmlCommand()).execute({
      command, args: carrier.args, argumentValues: carrier, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), input);
    assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
    const retained = new TextDecoder().decode(await readFuseFile(fs, output));
    assert.ok(retained.length > 0);
    if (command === 'pdftohtml' && (flags.includes('-xml') || flags.includes('-c'))) {
      assert.ok(retained.includes(flags.includes('-xml') ? 'size="15"' : 'font-size:15px'), retained);
      assert.ok(!retained.includes(flags.includes('-xml') ? 'size="1"' : 'font-size:1px'), retained);
      for (const letter of ['A', 'B', 'C']) assert.ok(retained.includes(letter), retained);
      if (flags.includes('-xml')) for (const text of retained.split('<text ').slice(1)) {
        const height = Number(text.split('height="')[1]!.split('"')[0]);
        assert.ok(height > 1, text);
      }
    }
    if (command === 'pdftotext') {
      const sdk = extractPdfToTextBytes(input, args.slice(0, -2));
      assert.equal(sdk.exitCode, 0);
      assert.equal(sdk.output, retained);
      // Reflected glyphs occupy separate layout columns, separated by three spaces.
      if (font === 'Type3' && control !== 'first-six') assert.equal(retained, control === 'negative' ? 'C   B   A\n\f' : 'ABC\n\f');
    }
    for (const run of command === 'pdftotext' ? [runPdftotextCli] : [runPdftohtmlCli, runPdftohtmlCliSync]) {
      const files = new Map([['/input.pdf', input]]);
      const sdk = await run(args, files);
      assert.equal(sdk.exitCode, 0);
      assert.equal(sdk.stderr, '');
      assert.equal('output' in sdk ? sdk.output : new TextDecoder().decode(files.get(output)), retained);
    }
  });
}

for (const { command, flags, output } of modes) test(`${command} ${flags} preserves destination on timer abort`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input.pdf', original); await writeFuseFile(fs, output, new TextEncoder().encode('keep destination'));
  const controller = new AbortController(), reason = new Error('cancel extraction');
  const args = createCommandArguments([...flags, '/input.pdf', output]);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(async () => await (command === 'pdftotext' ? createPdftotextCommand() : createPdftohtmlCommand()).execute({
      command, args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
      stdin: (async function* () {})(), signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() {} },
    }), error => error === reason);
  } finally { clearTimeout(timer); }
  // Aborted output producers finish their asynchronous cleanup after rejection.
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, output)), 'keep destination');
  assert.deepEqual(await readFuseFile(fs, '/input.pdf'), original);
  assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
});

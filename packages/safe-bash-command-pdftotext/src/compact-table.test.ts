import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftotextCommand, runPdftotextCli } from './index.js';

// PyMuPDF 1.26.4 fixtures, Poppler 26.12 logical/raw bytes. Keep the existing
// layout gaps and the native-compatible one-space layout control unchanged.
for (const [name, text, layout] of [
  ['table', 'Item Count\nApples 12\nPears 7', 'Item     Count\nApples    12\nPears     7'],
  ['table-one-space', 'Item Count\nApples 12\nPears 7', 'Item Count\nApples 12\nPears 7'],
  ['aligned', 'Label Value\nLabel Value\nLabel Value', 'Label   Value\nLabel   Value\nLabel   Value'],
  ['two-rows', 'Item Count\nApples 12', 'Item     Count\nApples    12'],
  ['spaces1', 'Item Count', 'Item Count'],
  ['spaces2', 'Item Count', 'Item Count'],
  ['spaces5', 'Item\n\nCount', 'Item   Count'],
  ['spaces10', 'Item\n\nCount', 'Item   Count'],
] as const) for (const mode of ['logical', 'raw', 'layout']) {
  it(`keeps compact multiline rows in both APIs (${name}, ${mode})`, async () => {
    const input = readFileSync(new URL(`../../pdf-ast/src/fixtures/compact-table/${name}.pdf`, import.meta.url));
    const flags = mode === 'logical' ? [] : [`-${mode}`];
    const expected = mode === 'layout' ? `${layout}\n\f` : mode === 'raw' ? text.replace(/\n\n/g, ' ') + '\f' : text + '\n\n\f';
    const args = createCommandArguments([...flags, '/input.pdf', '-']);
    const buffered = await runPdftotextCli(args.args, new Map([['/input.pdf', input]]));
    assert.equal(buffered.exitCode, 0);
    assert.equal(buffered.stderr, '');
    assert.equal(buffered.output, expected);

    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/input.pdf', input);
      const chunks: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: 'pdftotext', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(chunks).toString(), expected);
      assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
    } finally { await fs.destroy(); }
  });
}

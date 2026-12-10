import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftotextCommand, extractPdfToTextBytes } from './index.js';

for (const flags of [[], ['-colspacing', '1.5'], ['-colspacing', '0.7']]) it(`preserves justified prose and explicit spacing in a LibreOffice PDF: ${flags.join(' ')}`, async () => {
  const bytes = readFileSync(new URL('../../pdf-ast/src/fixtures/libreoffice-justified-paragraph.pdf', import.meta.url));
  const paragraph = [
    'He heard quiet steps behind him.', "That didn't bode well. Who could",
    'be following him this late at', 'night and in this deadbeat part of',
    'town? And at this particular', 'moment, just after he pulled off',
    'the big time and was making off', 'with the greenbacks.',
  ].join('\n') + '\n\n\f';
  const text = flags[1] === '0.7' ? paragraph.replace('town? And at this particular', 'town?\n\nAnd\n\nat\n\nthis\n\nparticular') : paragraph;
  const expected = 'ABC 123 XYZ\n' + text + text;
  const direct = extractPdfToTextBytes(bytes, flags);
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.stderr, '');
  assert.equal(direct.output, expected);

  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input.pdf', bytes);
  const args = createCommandArguments([...flags, '/input.pdf', '-']);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: 'pdftotext', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), expected);
  assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
});

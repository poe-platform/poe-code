import { expect, it, vi } from 'vitest';
import { Volume } from 'memfs';
import { createDocxInspectionCommandEngine, inspectDocumentShapes } from '../../src/sdk.js';
import { textContext, textFixture } from '../engine-fixtures/fixtures/text.js';
import { streamingFixture } from '../fixtures/streaming-filesystem.js';

const identity = 'xmlns:x="http://schemas.microsoft.com/office/word/2010/wordml" x:paraId="01234567" x:textId="89ABCDEF"';
const box = (content: string) => `<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="box" style="width:10pt;height:20pt"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
async function command(input: Uint8Array, args: string[], signal = textContext.signal) {
  const volume = Volume.fromJSON({ '/input.docx': Buffer.from(input), '/output.docx': 'Existing output', '/stdout': '', '/stderr': '' });
  const publish = vi.fn(async () => { throw new Error('Rejected edits cannot publish'); });
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(arg => new TextEncoder().encode(arg)), cwd: '/', signal,
    filesystem: { ...streamingFixture(async function* (path) { yield new Uint8Array(volume.readFileSync(path) as Buffer); }), publish },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { volume.appendFileSync('/stdout', bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync('/stderr', bytes); } }
  });
  expect(volume.readFileSync('/input.docx')).toEqual(Buffer.from(input));
  expect(volume.readFileSync('/output.docx', 'utf8')).toBe('Existing output');
  return { ...result, stdout: new Uint8Array(volume.readFileSync('/stdout') as Buffer), stderr: volume.readFileSync('/stderr', 'utf8') as string, publish };
}

it('edits identity-bearing text boxes through CLI and SDK inspection', async () => {
  const input = await textFixture(box(`<w:p ${identity}><w:r><w:t>Floating text box</w:t></w:r></w:p>`));
  expect((await inspectDocumentShapes(input, {}, textContext)).items[0]!.support).toBe('edit');
  const args = ['shapes', 'set', 'input.docx', '--shape', '1', '--text', 'Updated floating label'];
  const result = await command(input, [...args, '--output', '-']);
  expect(result.exitCode, result.stderr).toBe(0);
  const { openDocumentLocations } = await import('safe-bash-docx-engine/locations');
  const document = await openDocumentLocations(result.stdout, textContext);
  expect(document.text({ scope: 'text-boxes' }).text).toBe('Updated floating label');
  const xml = new TextDecoder().decode(document.snapshot().members.find(member => member.name === 'word/document.xml')!.bytes);
  expect(xml).toContain('x:paraId="01234567" x:textId="89ABCDEF"');
});

it.each([false, true])('retains source and output for unsupported bindings or unsupported shape batches (batch=%s)', async batch => {
  const input = await textFixture(box(`<w:p ${identity}><w:r><w:t>Valid</w:t></w:r></w:p>`) + box(`<w:p ${identity} x:unknownBinding="opaque"><w:r><w:t>Bound</w:t></w:r></w:p>`));
  const args = batch ? ['batch', 'input.docx', '--ops-json', JSON.stringify({ version: 1, operations: [
    { operation: 'shapes.set', arguments: { shape: 1, text: 'Changed' } },
    { operation: 'shapes.set', arguments: { shape: 2, text: 'Changed' } }
  ] })] : ['shapes', 'set', 'input.docx', '--all', '--text', 'Changed'];
  const result = await command(input, [...args, '--output', 'output.docx', '--force', '--json']);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(new TextDecoder().decode(result.stdout))).toMatchObject({ ok: false, affected: 0, errors: [{ code: batch ? 'unsupported-profile' : 'unsupported-edit' }] });
  expect(result.publish).not.toHaveBeenCalled();
});

it.each(['cancelled', 'limited'])('keeps shape assignment publication atomic when %s', async reason => {
  const input = await textFixture(box(`<w:p ${identity}><w:r><w:t>Original</w:t></w:r></w:p>`));
  const controller = new AbortController();
  if (reason === 'cancelled') controller.abort();
  const result = await command(input, ['shapes', 'set', 'input.docx', '--shape', '1', '--text', 'Changed', '--output', 'output.docx', '--force', '--json', ...(reason === 'limited' ? ['--limit', 'insertedNodes=1'] : [])], controller.signal);
  expect(result.exitCode).toBe(reason === 'cancelled' ? 130 : 4);
  expect(result.publish).not.toHaveBeenCalled();
});

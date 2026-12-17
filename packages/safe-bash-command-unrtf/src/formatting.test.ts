import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRtf, renderRtfSync, UnrtfError, type UnrtfRenderOptions } from './index.js';

const encode = (text: string) => new TextEncoder().encode(text);
async function render(input: string, options: Partial<UnrtfRenderOptions> = {}) {
  async function* source() { for (const byte of encode(input)) yield Uint8Array.of(byte); }
  let output = '';
  for await (const chunk of renderRtf(source(), { format: 'html', signal: new AbortController().signal, ...options })) {
    output += new TextDecoder().decode(chunk);
  }
  return output;
}
const document = (body: string) => '<!DOCTYPE html><html><body>' + body + '</body></html>';

// The strict projection uses semantic HTML. GNU tags below are recorded from
// outputs/html.conf and outputs/latex.conf in the pinned 0.21.10 archive.
const cases = [
  [String.raw`{\rtf1\qc A{\super 2}B}`, '<p style="text-align:center">A<sup>2</sup>B</p>'],
  [String.raw`{\rtf1\qr\b A{\sub 2\plain N}B\par\pard C}`, '<p style="text-align:right"><strong>A</strong><strong><sub>2</sub></strong>N<strong>B</strong></p><p><strong>C</strong></p>'],
  [String.raw`{\rtf1\super A\sub B\nosupersub C\super D\super0 E}`, '<p><sup>A</sup><sub>B</sub>C<sup>D</sup>E</p>'],
  [String.raw`{\rtf1\qj A\line B\par\ql C}`, '<p style="text-align:justify">A<br>B</p><p style="text-align:left">C</p>'],
  [String.raw`{\rtf1{\qc A\par}B}`, '<p style="text-align:center">A</p><p>B</p>'],
  [String.raw`{\rtf1\qc A\plain B\par C}`, '<p style="text-align:center">AB</p><p style="text-align:center">C</p>'],
] as const;
for (const [input, body] of cases) test('strict formatting: ' + input, async () => {
  assert.equal(await render(input), document(body));
  assert.equal(renderRtfSync(encode(input), { format: 'html', signal: new AbortController().signal }), document(body));
});
for (const [format, body] of [
  ['html', '<center>A<sup>2</sup>B<sub>3</sub>C</center>'],
  ['latex', '\\center{A$^{2}$B$_{3}$C}'],
] as const) test('GNU ' + format + ' preserves scoped alignment and scripts', async () => {
  const input = String.raw`{\rtf1\qc A{\super 2}B{\sub 3}C}`;
  const options = { format, profile: 'gnu-0.21.10' as const, quiet: true, signal: new AbortController().signal };
  const output = await render(input, options);
  assert.ok(output.includes(body), output);
  assert.equal(renderRtfSync(encode(input), options), output);
});
for (const profile of ['standards-strict', 'gnu-0.21.10'] as const) {
  test(profile + ' rejects unsupported table structure in both renderers', async () => {
    for (const controls of ['clmgf', 'clmrg', 'clvmgf', 'clvmrg', 'itap2', 'nestcell', 'nestrow', 'trowd']) {
      const input = String.raw`{\rtf1\trowd` + "\\" + controls + String.raw` A\cell\row}`;
      const options = { profile, format: 'html' as const, signal: new AbortController().signal };
      const failure = (error: unknown) => error instanceof UnrtfError && error.code === 'E_PARSE';
      await assert.rejects(() => render(input, options), failure);
      assert.throws(() => renderRtfSync(encode(input), options), failure);
    }
  });
  test(profile + ' plain text keeps scripts as text and ignores inert table controls', async () => {
    const input = String.raw`{\rtf1\qc A{\super 2}B{\object\clmgf HIDDEN}}`;
    const output = await render(input, { profile, format: 'text', quiet: true });
    assert.equal(output, profile === 'standards-strict' ? 'A2B' : '\n-----------------\nA2B');
  });
}

test('new HTML wrappers count toward output limits', async () => {
  for (const profile of ['standards-strict','gnu-0.21.10'] as const) {
    const input = String.raw`{\rtf1\qc A{\super 2}B}`;
    const output = await render(input, { profile, quiet:true });
    await assert.rejects(() => render(input, { profile, quiet:true, limits:{outputBytes:encode(output).length-1} }),
      (error:unknown) => error instanceof UnrtfError && error.resource === 'outputBytes');
    assert.equal(await render(input, { profile, quiet:true, limits:{outputBytes:encode(output).length} }), output);
  }
});

test('GNU paragraph and character resets remain independent', async () => {
  const input = String.raw`{\rtf1\qc\super A\plain B\par\pard C\sub D\nosupersub E}`;
  const options = {profile:'gnu-0.21.10' as const,format:'html' as const,quiet:true,signal:new AbortController().signal};
  const output = await render(input, options);
  assert.ok(output.includes('<center><sup>A</sup>B</center><br>\nC<sub>D</sub>E'), output);
  assert.equal(renderRtfSync(encode(input),options),output);
});

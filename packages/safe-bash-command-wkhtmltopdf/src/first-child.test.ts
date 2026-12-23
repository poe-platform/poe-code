import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { PdfDocument } from '@poe-code/pdf-ast';
import { toByteSource } from 'safe-bash-contracts/io';
import { createWkhtmltopdfCommand } from './command.js';

async function render(css: string, body: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input.html', new TextEncoder().encode(`<html><head><style>${css}</style></head><body>${body}</body></html>`));
  const errors: string[] = [];
  const result = await createWkhtmltopdfCommand().execute({
    command: 'wkhtmltopdf', env: {}, args: ['-q', '/input.html', '/out.pdf'],
    fs, cwd: '/', signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
  });
  return { result, errors: errors.join(''), fs };
}

const red = { r: 1, g: 0, b: 0 };
const black = { r: 0.12, g: 0.12, b: 0.12 };
const blue = { r: 0, g: 0, b: 1 };
for (const [name, css, body, expected] of [
  ['table reproduction', 'th:first-child {color:red}', '<table><tr><th>First</th><th>Second</th></tr></table>', [['First', red], ['Second', { r: 0.1, g: 0.1, b: 0.12 }]]],
  ['paragraph reproduction', 'p:first-child {color:red}', '<p>First</p><p>Second</p>', [['First', red], ['Second', black]]],
  ['element siblings and separate parents', 'p:first-child {color:red}', '<section> \n<!-- lead --><p>A</p><p>B</p></section><section><div>C</div><p>D</p></section><section>text<!-- lead --><p>E</p><p>F</p></section>', [['A', red], ['B', black], ['C', black], ['D', black], ['text', black], ['E', red], ['F', black]]],
  ['type class child and descendant selectors', 'article > section:first-child p.mark:first-child {color:red}', '<article><section><p class="mark">A</p><p class="mark">B</p></section><section><p class="mark">C</p></section></article><article><section><div><p class="mark">D</p></div></section></article>', [['A', red], ['B', black], ['C', black], ['D', red]]],
  ['class specificity beats type', 'p:first-child {color:red} body p {color:blue}', '<p>A</p><p>B</p>', [['A', red], ['B', blue]]],
  ['equal class specificity obeys later class rule', 'p:first-child {color:red} p.mark {color:blue}', '<p class="mark">A</p>', [['A', blue]]],
  ['equal class specificity obeys later pseudo rule', 'p.mark {color:blue} p:first-child {color:red}', '<p class="mark">A</p>', [['A', red]]],
  ['ID specificity beats pseudo class', '#chosen {color:blue} p:first-child {color:red}', '<p id="chosen">A</p>', [['A', blue]]],
  ['important beats specificity', 'p:first-child {color:red} p {color:blue!important}', '<p>A</p>', [['A', blue]]],
  ['case insensitive pseudo class', 'p:FIRST-CHILD {color:red}', '<p>A</p><p>B</p>', [['A', red], ['B', black]]],
] as const) {
  test(name, async () => {
    const { result, errors, fs } = await render(css, body);
    assert.equal(result.exitCode, 0, errors);
    assert.equal(errors, '');
    const page = PdfDocument.load(await readFuseFile(fs, '/out.pdf')).getPage(0);
    const glyphs = page.evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    const actual = glyphs.map(g => [g.unicode, g.color]);
    assert.deepEqual(actual, expected.flatMap(([text, color]) => [...text].map(character => [character, color])));
  });
}
for (const selector of ['p:last-child', 'p:nth-child(1)', 'p:hover', 'p:first-child()', 'p::first-child']) {
  test(`explicitly unsupported: ${selector}`, async () => {
    const { result, errors } = await render(`${selector}{color:red}`, '<p>A</p><p>B</p>');
    assert.equal(result.exitCode, 1);
    assert.match(errors, /UNSUPPORTED_CAPABILITY/);
  });
}

test('table text styles inherit through sections and rows, with cell sizes determining row height', async () => {
  const { result, errors, fs } = await render('', `<table style="font-size:10pt;color:blue">
    <tbody style="font-size:12pt"><tr style="color:red"><td style="font-size:30pt">A<br>B</td><td>C</td></tr>
    <tr><td>D</td><td>E</td></tr></tbody></table>`);
  assert.equal(result.exitCode, 0, errors);
  const glyphs = PdfDocument.load(await readFuseFile(fs, '/out.pdf')).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.color]), [
    ['A', 30, red], ['B', 30, red], ['C', 12, red], ['D', 12, blue], ['E', 12, blue],
  ]);
  assert.ok(glyphs[3]!.bbox[3] < glyphs[1]!.bbox[1], 'the next row must be below the large multiline cell');
});

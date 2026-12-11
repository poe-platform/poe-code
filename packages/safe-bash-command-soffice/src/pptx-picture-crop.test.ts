import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { PdfDocument, encodePng } from '@poe-code/pdf-ast';
import { decodePngImage } from '@poe-code/image-ast';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from './index.js';

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = Uint8Array.from({length: 80 * 40 * 4}, (_, i) => {
  const x = Math.floor(i / 4) % 80, y = Math.floor(i / 320);
  return [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]][Number(x >= 40) + 2 * Number(y >= 20)]![i % 4]!;
});
function deck(edges: readonly number[], transform: string) {
  return createStoredZipArchive({
    'ppt/presentation.xml': encode('<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId r:id="s"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    'ppt/_rels/presentation.xml.rels': encode('<Relationships><Relationship Id="s" Target="slides/slide1.xml"/></Relationships>'),
    'ppt/slides/slide1.xml': encode(`<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:pic><p:blipFill><a:blip r:embed="image"/>${edges.length ? `<a:srcRect ${edges.map((v, i) => `${['l','t','r','b'][i]}="${v}"`).join(' ')}/>` : ''}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm ${transform}><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm></p:spPr></p:pic></p:sld>`),
    'ppt/slides/_rels/slide1.xml.rels': encode('<Relationships><Relationship Id="image" Target="../media/image.png"/></Relationships>'),
    'ppt/media/image.png': encodePng({width: 80, height: 40, data: pixels.slice()})
  });
}
for (const edges of [[], [0,0,0,0], [50000,0,0,0], [0,50000,0,0], [0,0,50000,0], [0,0,0,50000], [25000,10000,0,20000]])
for (const transform of ['', 'flipH="1"', 'flipV="1"', 'rot="5400000"', 'rot="5400000" flipH="1" flipV="1"'])
it(`crops PPTX source ${edges} before ${transform || 'untransformed placement'}`, async () => {
  const input = deck(edges, transform), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/deck.pptx', input);
  let stderr = '';
  const result = await createSofficeCommand().execute({command:'soffice', cwd:'/', env:{}, fs,
    ...createCommandArguments(['--headless','--convert-to','pdf','/deck.pptx']), signal:new AbortController().signal, stdin:toByteSource(''),
    stdout:{async write() {}}, stderr:{async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, '/deck.pptx'), input);
  const page = PdfDocument.load(await readFuseFile(fs, '/deck.pdf')).getPage(0);
  assert.deepEqual(page.evaluateDisplayList().images[0]!.decodedRgba, pixels);
  const raster = decodePngImage(page.renderToPng({scale:1}));
  // Sample source quadrants through the inverse authored transform, including outside the frame.
  for (const u of [-0.1, 0.2, 0.8, 1.1]) for (const v of [-0.1, 0.2, 0.8, 1.1]) {
    let dx = (u - 0.5) * 144, dy = (v - 0.5) * 72;
    if (transform.includes('rot=')) [dx, dy] = [-dy, dx];
    const x = Math.floor(144 + dx), y = Math.floor(108 + dy);
    const offset = (y * raster.width + x) * 4;
    const sx = (edges[0] ?? 0) / 100000 + (transform.includes('flipH') ? 1-u : u) * (1 - ((edges[0] ?? 0) + (edges[2] ?? 0))/100000);
    const sy = (edges[1] ?? 0) / 100000 + (transform.includes('flipV') ? 1-v : v) * (1 - ((edges[1] ?? 0) + (edges[3] ?? 0))/100000);
    const expected = u < 0 || u > 1 || v < 0 || v > 1 ? [255,255,255] : [[255,0,0],[0,255,0],[0,0,255],[255,255,0]][Number(sx >= 0.5) + 2 * Number(sy >= 0.5)];
    assert.deepEqual([...raster.data.subarray(offset,offset+3)], expected, `frame sample ${u},${v}`);
  }
});

for (const failure of ['empty crop', 'invalid crop', 'input limit', 'output limit', 'cancel'])
it(`preserves source and previous PDF on ${failure}`, async () => {
  const input = deck(failure === 'empty crop' ? [50000,0,50000,0] : failure === 'invalid crop' ? [NaN] : [50000,0,0,0], '');
  const fs = createMemoryFuseFileSystem(), previous = encode('previous PDF'), controller = new AbortController();
  await writeFuseFile(fs, '/deck.pptx', input); await writeFuseFile(fs, '/deck.pdf', previous);
  const reason = new Error('cancel crop output');
  const conversion = runSofficeFileCli(['--convert-to','pdf','/deck.pptx'], {
    filesystem: {...fs, async publish(...args) { if (failure === 'cancel') controller.abort(reason); return fs.publish!(...args); }},
    signal:controller.signal, limits:failure === 'input limit' ? {maxInputBytes:1} : failure === 'output limit' ? {maxOutputBytes:1} : {},
    stdout:{async write() {}}, stderr:{async write() {}}
  });
  if (failure.endsWith('crop')) assert.equal((await conversion).exitCode, 1);
  else await assert.rejects(conversion, error => failure === 'cancel' ? error === reason : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, '/deck.pptx'), input);
  assert.deepEqual(await readFuseFile(fs, '/deck.pdf'), previous);
});

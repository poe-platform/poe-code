import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = new Uint8Array(8 * 4 * 4);
for (let i = 0; i < 32; i++) pixels.set([220, 40, 60, [255, 128, 0, 255][Math.floor(i % 8 / 2)]!], i * 4);
const media = encodePng({width: 8, height: 4, data: pixels});
function document(effect = "", rotation = 30, story = "body", mixed = false) {
  const namespaces = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const picture = `<w:p>${mixed ? '<w:r><w:t>Inline</w:t></w:r>' : ''}<w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image">${effect}</a:blip></pic:blipFill><pic:spPr><a:xfrm rot="${rotation * 60000}"><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const relationships = '<Relationship Id="image" Target="media/image.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/>';
  const entries: Record<string, Uint8Array> = {
    'word/document.xml': encode(`<w:document ${namespaces}><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p>${story === 'body' ? picture : ''}<w:p><w:r><w:t>After</w:t></w:r></w:p>${story === 'body' ? '' : `<w:sectPr><w:${story}Reference w:type="default" r:id="story"/></w:sectPr>`}</w:body></w:document>`),
    'word/_rels/document.xml.rels': encode(`<Relationships>${relationships}${story === 'body' ? '' : `<Relationship Id="story" Target="${story}.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}"/>`}</Relationships>`),
    'word/media/image.png': media
  };
  if (story !== 'body') {
    const tag = story === 'header' ? 'hdr' : 'ftr';
    entries[`word/${story}.xml`] = encode(`<w:${tag} ${namespaces}>${picture}</w:${tag}>`);
    entries[`word/_rels/${story}.xml.rels`] = encode(`<Relationships>${relationships}</Relationships>`);
  }
  return createStoredZipArchive(entries);
}
async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), args = ['--headless', '--convert-to', 'pdf', '/input.docx'];
  const files = new Map([['/input.docx', input]]);
  if (route !== 'command') {
    const result = await (route === 'sync' ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get('/input.docx'), original);
    return PdfDocument.load(files.get('/input.pdf')!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.docx', input);
    const result = await createSofficeCommand().execute({command: 'soffice', cwd: '/', env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), original);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf'));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2: alphaModFix affects rotated Draw pictures,
// while effect-free unrotated Writer pictures in all three stories ignore it.
// Transparency is an integer percent: amt=33333 paints with 33% opacity.
for (const route of ['command', 'sync'])
for (const [story, rotation, mixed] of [['body', 30, false], ['body', 30, true], ['body', 0, false], ['header', 0, false], ['footer', 0, false]] as const)
it(`composites DOCX picture alpha without changing pixels or layout (${route}, ${story}, ${rotation}, mixed=${mixed})`, async () => {
  let baseline: PdfDisplayList | undefined, payloads: Uint8Array[] | undefined;
  for (const [amount, alpha] of [[undefined, 1], [0, 0], [33333, 0.33], [50000, 0.5], [100000, 1]] as const) {
    const pdf = await convert(document(amount === undefined ? '' : `<a:alphaModFix amt="${amount}"/>`, rotation, story, mixed), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    const imagePayloads = [...pdf.cos.objects.values()].flatMap(({value}) => {
      if (value.kind !== "stream") return [];
      const subtype = dictGet(value.dict, "Subtype");
      return subtype?.kind === "name" && subtype.decoded === "Image" ? [value.rawBytes] : [];
    });
    if (!baseline) {baseline = display; payloads = imagePayloads; assert.equal(payloads.length, 2);}

    const opacity = rotation ? alpha : 1;
    assert.deepEqual(display.glyphs, baseline.glyphs, 'picture opacity preserves text and layout');
    assert.equal(display.images.length, opacity === 0 ? 0 : 1, 'count painted images, not shared resources');
    if (opacity) {
      assert.deepEqual(display.images[0]!.matrix, baseline.images[0]!.matrix);
      assert.deepEqual(imagePayloads, payloads, 'preserve encoded RGB and intrinsic alpha independently of paint opacity');
    }
    const [a, b, c, d, e, f] = baseline.images[0]!.matrix;
    for (const [x, sourceAlpha] of [[0.125, 1], [0.375, 128 / 255], [0.625, 0]] as const) {
      const bitmap = page.renderToBitmap({dpi: 72, hideText: true, cropRect: {x: Math.floor(a * x + c * 0.5 + e), y: Math.floor(page.height - b * x - d * 0.5 - f), width: 1, height: 1}});
      for (const [channel, color] of [220, 40, 60].entries()) {
        const expected = Math.round(255 + (color - 255) * sourceAlpha * opacity);
        assert.ok(Math.abs(bitmap.data[channel]! - expected) <= 2, `${amount}: sample ${x}, channel ${channel}: ${bitmap.data[channel]} vs ${expected}`);
      }
    }
  }
});

for (const route of ['command', 'sync']) it(`ignores the other DrawingML alpha effects (${route})`, async () => {
  for (const rotation of [0, 30]) {
    const baseline = (await convert(document('', rotation), route)).getPage(0).renderToBitmap({dpi: 24});
    for (const effect of ['<a:alphaRepl a="50000"/>', '<a:alphaBiLevel thresh="50000"/>', '<a:alphaInv/>', '<a:alphaCeiling/>', '<a:alphaFloor/>']) {
      const page = (await convert(document(effect, rotation), route)).getPage(0);
      assert.deepEqual(page.renderToBitmap({dpi: 24}), baseline, effect);
    }
  }
});

it('uses the same opacity in the buffered asynchronous API', async () => {
  const input = document('<a:alphaModFix amt="50000"/>');
  const actual = (await convert(input, 'async')).getPage(0), expected = (await convert(input, 'command')).getPage(0);
  assert.deepEqual(actual.renderToBitmap({dpi: 24}), expected.renderToBitmap({dpi: 24}));
});

for (const failure of ['limit', 'cancel'] as const) it(`keeps opacity conversion atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === 'cancel') controller.abort(new Error('cancel opacity publication'));
    return backing.publish!(...args);
  }};
  const input = document('<a:alphaModFix amt="50000"/>'), previous = encode('existing PDF');
  try {
    await writeFuseFile(fs, '/input.docx', input); await writeFuseFile(fs, '/input.pdf', previous);
    await assert.rejects(runSofficeFileCli(['--convert-to', 'pdf', '/input.docx'], {filesystem: fs, signal: controller.signal,
      limits: failure === 'limit' ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), input);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), previous);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['input.docx', 'input.pdf']);
  } finally {await backing.destroy();}
});

for (const route of ['sync', 'async']) it(`rejects malformed rotated opacity without replacing output (${route})`, async () => {
  for (const amount of ['NaN', '-1', '100001', '1e4', '9'.repeat(65)]) {
    const input = document(`<a:alphaModFix amt="${amount}"/>`), previous = encode('existing PDF');
    const files = new Map([['/input.docx', input], ['/input.pdf', previous]]);
    const result = await (route === 'sync' ? runSofficeCliSync : runSofficeCli)(['--convert-to', 'pdf', '/input.docx'], files);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Invalid DOCX picture opacity/);
    assert.deepEqual(files.get('/input.docx'), input);
    assert.deepEqual(files.get('/input.pdf'), previous);
  }
});

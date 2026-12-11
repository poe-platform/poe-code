import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fill = (value: string, scheme = false) => `<a:solidFill><a:${scheme ? 'schemeClr' : 'srgbClr'} val="${value}"/></a:solidFill>`;
const defaults = (value: string, scheme = false) => `<a:lvl1pPr><a:defRPr>${fill(value, scheme)}</a:defRPr></a:lvl1pPr>`;
const relationship = (type: string, target: string) => `<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let error = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {error += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, error);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
it("paints the supplied automatic and explicit-black text identically without moving glyphs", async () => {
  const automatic = await convert(new Uint8Array(readFileSync(new URL('./fixtures/pptx-auto-color.pptx', import.meta.url))));
  const explicit = await convert(new Uint8Array(readFileSync(new URL('./fixtures/pptx-direct-black.pptx', import.meta.url))));
  assert.ok(automatic.glyphs.length);
  assert.deepEqual(automatic.glyphs.map(g => [g.unicode, g.matrix, g.fontSize]), explicit.glyphs.map(g => [g.unicode, g.matrix, g.fontSize]));
  for (const glyph of [...automatic.glyphs, ...explicit.glyphs]) assert.deepEqual(glyph.color, {r:0,g:0,b:0});
});

for (const source of ['fallback', 'presentation', 'master', 'layout', 'shape', 'paragraph', 'master-placeholder', 'layout-paragraph', 'scheme-run', 'map-override', 'system-theme'] as const) {
  it(`resolves ${source} text defaults and preserves an explicit run override and shape/background fills`, async () => {
    const parts: Record<string, Uint8Array> = {
      'ppt/presentation.xml': encode(`<p:presentation xmlns:p="p" xmlns:a="a"><p:defaultTextStyle>${source === 'presentation' ? defaults('0000FF') : source === 'fallback' ? '' : defaults('00FF00')}</p:defaultTextStyle></p:presentation>`),
      'ppt/slides/_rels/slide1.xml.rels': encode(relationship('slideLayout', '../slideLayouts/slideLayout1.xml')),
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels': encode(relationship('slideMaster', '../slideMasters/slideMaster1.xml')),
      'ppt/slideMasters/_rels/slideMaster1.xml.rels': encode(relationship('theme', '../theme/selected.xml')),
      'ppt/slideMasters/slideMaster1.xml': encode(`<p:sldMaster xmlns:p="p" xmlns:a="a"><p:clrMap tx1="accent2"/><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:lstStyle>${source === 'master-placeholder' ? defaults('0000FF') : ''}</a:lstStyle></p:txBody></p:sp></p:spTree></p:cSld><p:txStyles><p:bodyStyle>${['master', 'map-override', 'system-theme'].includes(source) ? defaults('tx1', true) : ''}</p:bodyStyle></p:txStyles></p:sldMaster>`),
      'ppt/slideLayouts/slideLayout1.xml': encode(`<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="7"/></p:nvPr></p:nvSpPr><p:txBody><a:lstStyle>${source === 'layout' ? defaults('accent2', true) : ''}</a:lstStyle><a:p><a:pPr><a:defRPr>${source === 'layout-paragraph' ? fill('0000FF') : ''}</a:defRPr></a:pPr></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`),
      'ppt/theme/selected.xml': encode(`<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="0000FF"/></a:accent1><a:accent2>${source === 'system-theme' ? '<a:sysClr val="windowText" lastClr="0000FF"/>' : source === 'map-override' ? '<a:srgbClr val="00FF00"/>' : '<a:srgbClr val="0000FF"/>'}</a:accent2></a:clrScheme></a:themeElements></a:theme>`),
      'ppt/theme/theme1.xml': encode('<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:accent2><a:srgbClr val="00FF00"/></a:accent2></a:clrScheme></a:themeElements></a:theme>'),
      'ppt/slides/slide1.xml': encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:bg><p:bgPr>${fill('00FF00')}</p:bgPr></p:bg><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="7"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="2540000" cy="2540000"/></a:xfrm><a:prstGeom prst="rect"/>${fill('FFFF00')}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${source === 'shape' ? defaults('0000FF') : ''}</a:lstStyle><a:p><a:pPr><a:defRPr>${source === 'paragraph' ? fill('0000FF') : ''}</a:defRPr></a:pPr><a:r><a:rPr>${source === 'scheme-run' ? fill('accent2', true) : ''}</a:rPr><a:t>A</a:t></a:r><a:r><a:rPr>${fill('FF0000')}</a:rPr><a:t>R</a:t></a:r><a:r><a:rPr>${source === 'scheme-run' ? fill('accent2', true) : ''}</a:rPr><a:t>B</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>${source === 'map-override' ? '<p:clrMapOvr><a:overrideClrMapping tx1="accent1"/></p:clrMapOvr>' : ''}</p:sld>`)
    };
    const page = await convert(createStoredZipArchive(parts));
    assert.equal(page.glyphs.map(g => g.unicode).join(''), 'ARB');
    assert.deepEqual(page.glyphs.map(g => g.color), [{r:0,g:0,b:source === 'fallback' ? 0 : 1}, {r:1,g:0,b:0}, {r:0,g:0,b:source === 'fallback' ? 0 : 1}]);
    assert.deepEqual(page.paths.filter(p => p.fillColor).map(p => p.fillColor), [{r:0,g:1,b:0}, {r:1,g:1,b:0}]);
  });
}

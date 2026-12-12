import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const solid = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const cell = (text: string, fill = "") => `<a:tc><a:txBody><a:p><a:r><a:rPr>${solid("000000")}</a:rPr><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr>${fill}</a:tcPr></a:tc>`;
function deck(rows: string[], styles = "", flags = 'firstRow="1"') {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:graphicFrame><p:xfrm><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="1828800"/></p:xfrm><a:tbl><a:tblPr ${flags}><a:tableStyleId>custom</a:tableStyleId></a:tblPr>${rows.map(row => `<a:tr>${row}</a:tr>`).join("")}</a:tbl></p:graphicFrame></p:sld>`),
    "ppt/_rels/presentation.xml.rels": encode('<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "ppt/theme/theme1.xml": encode('<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:accent2><a:srgbClr val="00FF00"/></a:accent2></a:clrScheme></a:themeElements></a:theme>'),
    "ppt/tableStyles.xml": encode(`<a:tblStyleLst xmlns:a="a"><a:tblStyle styleId="custom">${styles}</a:tblStyle></a:tblStyleLst>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pptx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}
const fills = (page: Awaited<ReturnType<typeof convert>>) => page.evaluateDisplayList().paths.filter(path => path.fillColor);
const region = (name: string, fill: string) => `<a:${name}><a:tcStyle><a:fill>${fill}</a:fill></a:tcStyle></a:${name}>`;

for (const [fixture, color] of [["2x2", {r: 1, g: 1, b: 1}], ["red-fill", {r: 1, g: 0, b: 0}]] as const)
  it(`preserves all four authored ${fixture} table cell fills from the supplied PPTX`, async () => {
    const page = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/pptx-table-${fixture}.pptx`, import.meta.url))));
    assert.deepEqual(fills(page).map(path => path.fillColor), [color, color, color, color]);
    const borders = page.evaluateDisplayList().paths.filter(path => path.strokeColor).flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    assert.equal(borders.length, 2);
    const top = borders[0]!;
    assert.deepEqual(fills(page).map(path => path.segments[0]), [0, 1, 2, 3].map(i => ({
      kind: "rect", x: top.x + i % 2 * top.width / 2, y: top.y - Math.floor(i / 2) * top.height, width: top.width / 2, height: top.height
    })));
    assert.equal(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Cell 11Cell 12Cell 21Cell 22");
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const x = Math.ceil(top.x + 100), y = Math.ceil(page.height - top.y - 12), pixel = (y * raster.width + x) * 4;
    assert.deepEqual(Array.from(raster.data.subarray(pixel, pixel + 4)), [color.r * 255, color.g * 255, color.b * 255, 255]);
  });

it("uses table style fills only for cells without direct overrides, with text painted above the fill", async () => {
  const page = await convert(deck([cell("A", solid("FFFFFF")) + cell("B"), cell("C") + cell("D", solid("FF0000"))],
    region("wholeTbl", solid("00FF00")) + region("firstRow", solid("0000FF"))));
  assert.deepEqual(fills(page).map(path => path.fillColor), [{r: 1, g: 1, b: 1}, {r: 0, g: 0, b: 1}, {r: 0, g: 1, b: 0}, {r: 1, g: 0, b: 0}]);
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  for (const glyph of page.evaluateDisplayList().glyphs) {
    const x = Math.floor(glyph.matrix[4] * 2), y = Math.floor((page.height - glyph.matrix[5] - 10) * 2);
    let dark = false;
    for (let py = y; py < y + 22; py++) for (let px = x; px < x + 16; px++) {
      const offset = (py * raster.width + px) * 4;
      if (raster.data[offset]! < 80 && raster.data[offset + 1]! < 80 && raster.data[offset + 2]! < 80) dark = true;
    }
    assert.ok(dark, `${glyph.unicode} remains visible above its cell background`);
  }
});

it("honors explicit noFill and does not mistake text or border fills for cell fills", async () => {
  const page = await convert(deck([cell("A", '<a:noFill/>') + cell("B", `<a:lnL>${solid("FF0000")}</a:lnL>`) + cell("C", solid("000000"))], region("wholeTbl", solid("00FF00"))));
  assert.deepEqual(fills(page).map(path => path.fillColor), [{r: 0, g: 1, b: 0}, {r: 0, g: 0, b: 0}]);
  assert.deepEqual(fills(await convert(deck([cell("A")]))), []);
});

it("retains row-band fills and per-cell overrides in body rows", async () => {
  const page = await convert(deck([cell("A"), cell("B", solid("FF0000")), cell("C")],
    region("band1H", solid("00FF00")) + region("band2H", solid("0000FF")), 'bandRow="1"'));
  assert.deepEqual(fills(page).map(path => path.fillColor), [{r: 0, g: 1, b: 0}, {r: 1, g: 0, b: 0}, {r: 0, g: 1, b: 0}]);
});

it("resolves theme cell and table colors while respecting disabled table regions", async () => {
  const theme = '<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>';
  const page = await convert(deck([cell("A") + cell("B", solid("FFFFFF")), cell("C", theme) + cell("D")],
    region("wholeTbl", theme) + region("firstRow", solid("FF0000")), 'firstRow="0"'));
  assert.deepEqual(fills(page).map(path => path.fillColor), [{r: 0, g: 1, b: 0}, {r: 1, g: 1, b: 1}, {r: 0, g: 1, b: 0}, {r: 0, g: 1, b: 0}]);
});

for (const failure of ["budget", "cancel"] as const) it(`preserves source and existing PDF on ${failure} while converting colored cells`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck([cell("A", solid("FF0000"))]), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel table conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

it("preserves recorded Writer no-border and 2pt red borders inside each cell box", async () => {
  // Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0:
  // explicit none emits no paths; authored 2pt solid #ff0000 emits red 2pt strokes.
  const plain = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-layout-plain.odt", import.meta.url))));
  const bordered = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-layout-border.odt", import.meta.url))));
  assert.equal(plain.paths.filter(path => path.strokeColor).length, 0);
  const paths = bordered.paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 16);
  for (const path of paths) {
    assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    assert.equal(path.strokeWidth, 2);
  }
  assert.equal(plain.glyphs.map(glyph => glyph.unicode).join(""), "R1C1R1C2R2C1R2C2After");
  assert.equal(bordered.glyphs[0]!.matrix[4] - plain.glyphs[0]!.matrix[4], 2);
  assert.equal(plain.glyphs[0]!.baselineY - bordered.glyphs[0]!.baselineY, 2);
  assert.deepEqual(paths[0]!.segments, [{kind: "move", x: 54, y: 737}, {kind: "line", x: 197.95, y: 737}]);
});

function styled(attributes: string, parent = 'fo:border="2pt solid #ff0000"', defaults = "") {
  const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:table="table" xmlns:text="text" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="table-cell"><style:table-cell-properties ${defaults}/></style:default-style><style:style style:name="Parent" style:family="table-cell"><style:table-cell-properties ${parent}/></style:style></office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Cell" style:family="table-cell" style:parent-style-name="Parent"><style:table-cell-properties ${attributes}/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell table:style-name="Cell"><text:p>A</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)
  });
}

it("inherits Writer cell borders and independently overrides sides including none", async () => {
  const paths = (await convert(styled('fo:border-left="none" fo:border-top="1pt solid #0000ff"'))).paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 3);
  const blue = paths.filter(path => path.strokeColor?.b === 1), red = paths.filter(path => path.strokeColor?.r === 1);
  assert.equal(blue.length, 1); assert.equal(blue[0]!.strokeWidth, 1);
  assert.equal(red.length, 2); assert.ok(red.every(path => path.strokeWidth === 2));
  const [start, end] = blue[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line" && start.y === end.y);
  assert.equal((await convert(styled('fo:border="none"'))).paths.filter(path => path.strokeColor).length, 0);
});

it("uses authored default borders without inventing unspecified edges", async () => {
  assert.equal((await convert(styled("", ""))).paths.filter(path => path.strokeColor).length, 0);
  const paths = (await convert(styled('fo:border-left="none"', "", 'fo:border-left="2pt solid #ff0000" fo:border-bottom="1pt solid #0000ff"'))).paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(paths[0]!.strokeWidth, 1);
});

for (const mode of ["cancel", "budget"] as const) it(`preserves existing output and source on ODT border export ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = styled(""), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = mode === "cancel" ? {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      controller.abort(failure); return fs.publish!(...args);
    }} : fs;
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const [name, dx, dy, rowHeight, strokes] of [
  ["all1", 1, 1, 28.8, 16], ["all4", 4, 4, 28.8, 16],
  ["left4", 4, 0, 28.8, 4], ["top4", 0, 4, 28.8, 4],
  ["padding6", 6, 6, 28.8, 0], ["border4-padding6", 10, 10, 33.8, 16]
] as const) it(`matches recorded Writer border-box control ${name}`, async () => {
  const plain = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-layout-plain.odt", import.meta.url))));
  const result = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-cell-border-next-${name}.odt`, import.meta.url))));
  assert.ok(Math.abs(result.glyphs[0]!.matrix[4] - plain.glyphs[0]!.matrix[4] - dx) < 0.01);
  assert.ok(Math.abs(plain.glyphs[0]!.baselineY - result.glyphs[0]!.baselineY - dy) < 0.01);
  assert.ok(Math.abs(result.glyphs[0]!.baselineY - result.glyphs[8]!.baselineY - rowHeight) < 0.01);
  const paths = result.paths.filter(path => path.strokeColor);
  assert.equal(paths.length, strokes);
  if (name === "all4") {
    assert.deepEqual(paths.slice(0, 4).map(path => path.segments), [
      [{kind: "move", x: 54, y: 736}, {kind: "line", x: 197.95, y: 736}],
      [{kind: "move", x: 195.95, y: 738}, {kind: "line", x: 195.95, y: 709.25}],
      [{kind: "move", x: 54, y: 711.25}, {kind: "line", x: 197.95, y: 711.25}],
      [{kind: "move", x: 56, y: 738}, {kind: "line", x: 56, y: 709.25}]
    ]);
  }
});

for (const model of ["collapsing", "separating"] as const) it(`matches recorded Writer ${model} edges and content box`, async () => {
  const result = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-border-model-${model}.odt`, import.meta.url))));
  const paths = result.paths.filter(path => path.strokeColor);
  assert.equal(paths.length, model === "collapsing" ? 6 : 16);
  for (const path of paths) {
    assert.equal(path.strokeWidth, 4);
    assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
  }
  assert.equal(result.glyphs[0]!.matrix[4], model === "collapsing" ? 54.1 : 58.1);
  assert.ok(Math.abs(result.glyphs[0]!.baselineY - 722.75) < 0.01);
  assert.ok(Math.abs(result.glyphs[8]!.baselineY - 693.95) < 0.01);
  if (model === "collapsing") {
    const expected = [[52, 736, 344, 736], [52, 707.2, 344, 707.2], [52, 678.4, 344, 678.4],
      [54, 738, 54, 676.4], [198, 738, 198, 676.4], [342, 738, 342, 676.4]];
    assert.deepEqual(paths.map(path => path.segments.flatMap(segment => {
      assert.ok(segment.kind === "move" || segment.kind === "line");
      return [segment.x, segment.y].map(value => Math.round(value * 100) / 100);
    })), expected);
  }
});

for (const order of [["Collapsed", "Separate"], ["Separate", "Collapsed"]]) it(`retains inherited border models per table: ${order.join(", ")}`, async () => {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:table="table" xmlns:text="text" xmlns:fo="fo"';
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="Parent" style:family="table"><style:table-properties table:border-model="collapsing"/></style:style>
      <style:style style:name="Collapsed" style:family="table" style:parent-style-name="Parent"/>
      <style:style style:name="Separate" style:family="table" style:parent-style-name="Parent"><style:table-properties table:border-model="separating"/></style:style>
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:border="4pt solid #ff0000" fo:padding="6pt"/></style:style>
      </office:automatic-styles><office:body><office:text>${order.map(name => `<table:table table:style-name="${name}"><table:table-row>${[1, 2].map(() => '<table:table-cell table:style-name="Cell"><text:p>A</text:p></table:table-cell>').join("")}</table:table-row></table:table>`).join("")}</office:text></office:body></office:document-content>`)
  });
  const result = await convert(input);
  const paths = result.paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 13); // Five shared edges plus eight separate cell edges.
  for (let table = 0; table < 2; table++) {
    assert.equal(result.glyphs[table * 2]!.matrix[4], order[table] === "Collapsed" ? 60.1 : 64.1);
  }
});

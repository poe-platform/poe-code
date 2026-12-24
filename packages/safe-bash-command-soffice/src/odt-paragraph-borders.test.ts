import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { odfBorders } from "./odp-cell-borders.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:paragraph-properties ${properties}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
});
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.15, `${actual} != ${expected}`);
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
function lines(page: Awaited<ReturnType<typeof convert>>[number]) {
  return page.paths.map(path => {
    assert.ok(path.strokeColor);
    const move = path.segments.find(segment => segment.kind === "move");
    const line = path.segments.find(segment => segment.kind === "line");
    assert.ok(move?.kind === "move" && line?.kind === "line");
    return {x1: move.x, y1: page.height - move.y, x2: line.x, y2: page.height - line.y, width: path.strokeWidth, color: path.strokeColor};
  });
}
{
  for (const [name, x, y, expected] of [
    ["plain", 54.1, 65.25, []],
    ["paragraph-border", 62.1, 73.25, [[54, 55, 557.95, 55], [556.95, 54, 556.95, 83.75], [54, 82.75, 557.95, 82.75], [55, 54, 55, 83.75]]],
    ["paragraph-bottom", 60.1, 71.25, [[54, 80.75, 557.95, 80.75]]]
  ] as const) it(`matches recorded LibreOffice WASM paragraph ${name} geometry (command)`, async () => {
    // LibreOffice WASM 24.8.8.0.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
    const pages = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-paragraph-borders/${name}.odt`, import.meta.url))), "command");
    assert.equal(pages.length, 1);
    const page = pages[0]!;
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "Paragraph border");
    near(page.glyphs[0]!.matrix[4], x); near(page.height - page.glyphs[0]!.baselineY, y);
    const actual = lines(page);
    assert.equal(actual.length, expected.length);
    for (const coordinates of expected) {
      const line = actual.find(line => Math.abs(line.x1 - coordinates[0]) < 0.15 && Math.abs(line.y1 - coordinates[1]) < 0.15);
      assert.ok(line, JSON.stringify(actual));
      [line.x1, line.y1, line.x2, line.y2].forEach((value, index) => near(value, coordinates[index]!));
      near(line.width, 2); assert.deepEqual(line.color, {r: 1, g: 0, b: 0});
    }
  });
}
for (const [name, width, color, x, y, expected] of [
  ["paragraph-dashed", 2, {r: 1, g: 0, b: 0}, 62.1, 73.25, [[54, 55, 557.95, 55], [556.95, 54, 556.95, 83.75], [557.95, 82.75, 54, 82.75], [55, 83.75, 55, 54]]],
  ["paragraph-dashed-bottom3", 3, {r: 0, g: 0, b: 1}, 60.1, 71.25, [[557.95, 81.25, 54, 81.25]]]
] as const) it(`matches recorded LibreOffice WASM ${name} strokes (command)`, async () => {
  // @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0,
  // core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: fixed [8 2.5] 0
  // at both 2pt and 3pt; bottom and left start at the far endpoint.
  const pages = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-paragraph-borders/${name}.odt`, import.meta.url))), "command");
  assert.equal(pages.length, 1);
  const page = pages[0]!;
  assert.equal(page.images.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Paragraph border");
  near(page.glyphs[0]!.matrix[4], x); near(page.height - page.glyphs[0]!.baselineY, y);
  assert.equal(page.paths.length, expected.length);
  lines(page).forEach((line, index) => {
    [line.x1, line.y1, line.x2, line.y2].forEach((value, axis) => near(value, expected[index]![axis]!));
    near(line.width, width); assert.deepEqual(line.color, color);
    assert.deepEqual(page.paths[index]!.dashArray, [8, 2.5]);
    assert.equal(page.paths[index]!.dashPhase, 0);
  });
});
it("retains inherited dashed sides across lines and cached overrides without leaking into solid strokes", async () => {
  const parent = style("Parent", 'fo:border="2pt dashed #ff0000" fo:padding="6pt" style:join-border="false"');
  const child = style("Child", 'fo:border-bottom="3pt solid #0000ff" fo:border-right="none"', "Parent");
  const off = style("Off", 'fo:border="none" fo:padding="0pt"', "Parent");
  const body = '<text:p text:style-name="Parent">Alpha<text:line-break/>Beta</text:p><text:p text:style-name="Child">C</text:p><text:p text:style-name="Child">D</text:p><text:p text:style-name="Off">After</text:p>';
  const page = (await convert(document(body, parent + child + off)))[0]!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AlphaBetaCDAfter");
  near(page.glyphs[0]!.matrix[4], 62); near(page.glyphs[5]!.matrix[4], 62);
  near(page.glyphs[9]!.matrix[4], 62); near(page.glyphs[10]!.matrix[4], 62); near(page.glyphs[11]!.matrix[4], 54);
  const dashed = page.paths.filter(path => path.strokeColor?.r === 1), solid = page.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(dashed.length, 8); assert.equal(solid.length, 2);
  for (const path of dashed) { assert.deepEqual(path.dashArray, [8, 2.5]); assert.equal(path.dashPhase, 0); }
  for (const path of solid) { assert.ok(!path.dashArray?.length); near(path.strokeWidth, 3); }
  const sides = lines(page).filter(line => line.x1 === line.x2).slice(0, 2);
  assert.equal(sides.length, 2);
  for (const side of sides) near(Math.abs(side.y2 - side.y1), 2 * 13.8 + 16);
});
it("inherits individual edges and padding, honors side resets, and frames multiline text only", async () => {
  const body = '<text:p text:style-name="Child">Alpha<text:line-break/>Beta</text:p><text:p text:style-name="Off">After</text:p>';
  const parent = style("Parent", 'fo:border="2pt solid #ff0000" fo:padding="6pt"');
  const child = style("Child", 'fo:border-left="4pt solid #0000ff" fo:border-right="none" fo:padding-left="10pt" fo:padding-bottom="0pt"', "Parent");
  const off = style("Off", 'fo:border="none" fo:padding="0pt"', "Parent");
  const page = (await convert(document(body, parent + child + off)))[0]!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AlphaBetaAfter");
  near(page.glyphs[0]!.matrix[4], 68); near(page.glyphs[5]!.matrix[4], 68); near(page.glyphs[9]!.matrix[4], 54);
  near(page.height - page.glyphs[0]!.baselineY, 73.25);
  const strokes = lines(page);
  assert.equal(strokes.filter(line => line.x1 === line.x2 && line.color?.r === 1).length, 0);
  const left = strokes.filter(line => line.color?.b === 1);
  assert.equal(left.length, 2);
  left.forEach(line => { near(line.x1, 56); near(line.width, 4); });
  near(left[0]!.y1, 54); near(left[0]!.y2, left[1]!.y1);
  near(left[1]!.y2, 54 + 8 + 2 * 13.8 + 2);
  assert.ok(strokes.every(line => Math.max(line.y1, line.y2) < page.height - page.glyphs[9]!.baselineY));
});
it("wraps inside inherited default padding and borders", async () => {
  const body = `<text:p>${"Word ".repeat(40)}</text:p>`;
  const defaults = (properties: string) => `<style:default-style style:family="paragraph"><style:paragraph-properties ${properties}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style>`;
  const plain = (await convert(document(body, defaults(""))))[0]!;
  const marked = (await convert(document(body, defaults('fo:border="2pt solid #ff0000" fo:padding-left="100pt" fo:padding-right="100pt"'))))[0]!;
  assert.equal(marked.glyphs.map(g => g.unicode.trim()).join(""), plain.glyphs.map(g => g.unicode.trim()).join(""));
  assert.ok(new Set(marked.glyphs.map(g => g.baselineY)).size > new Set(plain.glyphs.map(g => g.baselineY)).size);
  assert.ok(marked.glyphs.every(g => g.matrix[4] >= 156 && g.matrix[4] < 456));
});

it("reuses cached styles without losing explicit border and padding resets", async () => {
  const styles = style("Parent", 'fo:border="2pt solid #ff0000" fo:padding="6pt" style:join-border="false"') + style("Child", 'fo:border-left="none" fo:padding-left="0pt"', "Parent");
  const page = (await convert(document('<text:p text:style-name="Parent">P</text:p><text:p text:style-name="Child">C</text:p><text:p text:style-name="Child">C</text:p>', styles)))[0]!;
  near(page.glyphs[0]!.matrix[4], 62);
  near(page.glyphs[1]!.matrix[4], 54); near(page.glyphs[2]!.matrix[4], 54);
  assert.equal(lines(page).length, 10);
});
for (const borderStyle of ["solid", "dashed", "double", "inset", "groove", "ridge"]) for (const failure of ["storage", "cancel", "output"] as const) it(`preserves ${borderStyle} bordered paragraph source and destination on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Border">Body</text:p>', style("Border", `fo:border="2pt ${borderStyle} #ff0000" fo:padding="6pt"`)), previous = encode("previous PDF");
  const write = PagedStorage.prototype.write;
  let injected = false, largest = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    if (new TextDecoder().decode(bytes).startsWith('{"borders":')) {
      injected = true;
      if (failure === "storage") throw new Error("paragraph storage failed");
      if (failure === "cancel") controller.abort();
    }
    await write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const command = createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 1}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "storage") { assert.equal((await run()).exitCode, 1); assert.ok(diagnostic.includes("paragraph storage failed")); }
    else await assert.rejects(run, failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected); assert.ok(largest <= 16384, `largest storage write: ${largest}`);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});
for (const borderStyle of ["solid", "dashed", "double", "inset", "groove", "ridge"]) it(`keeps the last line, bottom padding, and ${borderStyle} border inside the page`, async () => {
  const body = `<text:p text:style-name="Border">${Array.from({length: 49}, (_, index) => `Line${index}`).join("<text:line-break/>")}</text:p><text:p>After</text:p>`;
  const pages = await convert(document(body, style("Border", `fo:border="2pt ${borderStyle} #ff0000" fo:padding="6pt"`)));
  assert.equal(pages.length, 2);
  assert.ok(pages[1]!.glyphs.map(g => g.unicode).join("").endsWith("Line48After"));
  for (const page of pages) for (const line of lines(page)) {
    assert.ok(Math.min(line.y1, line.y2) >= 54);
    assert.ok(Math.max(line.y1, line.y2) <= page.height - 54);
  }
  const bands = borderStyle === "groove" || borderStyle === "ridge" ? 3 : borderStyle === "double" || borderStyle === "inset" ? 2 : 1;
  for (const page of pages) assert.equal(lines(page).filter(line => line.y1 === line.y2).length, bands * 2);
  const bottom = lines(pages[1]!).filter(line => line.y1 === line.y2).slice(bands);
  assert.ok(bottom[0]!.y1 < pages[1]!.height - pages[1]!.glyphs.at(-1)!.baselineY);
});

it("reserves the closing border at a natural page break between joined paragraphs", async () => {
  const body = Array.from({length: 55}, (_, i) => `<text:p text:style-name="Border">Line${i}</text:p>`).join("");
  const pages = await convert(document(body, style("Border", 'fo:border="2pt solid #ff0000" fo:padding="1.4pt" fo:padding-bottom="30pt" fo:margin-top="0pt" fo:margin-bottom="0pt"')));
  assert.equal(pages.length, 2);
  assert.equal(pages.flatMap(page => page.glyphs.map(g => g.unicode)).join(""), Array.from({length: 55}, (_, i) => `Line${i}`).join(""));
  for (const page of pages) {
    assert.equal(lines(page).filter(line => line.y1 === line.y2).length, 2);
    for (const line of lines(page)) assert.ok(Math.max(line.y1, line.y2) <= page.height - 54, JSON.stringify(line));
  }
});

it("reserves large bottom clearance on every fragment without repeating the first-line indent", async () => {
  const content = Array.from({length: 100}, (_, i) => `Line${i}`);
  const body = `<text:p text:style-name="Border">${content.join("<text:line-break/>")}</text:p><text:p>After</text:p>`;
  const pages = await convert(document(body, style("Border", 'fo:border="2pt solid #ff0000" fo:padding="1.4pt" fo:padding-bottom="30pt" fo:text-indent="12pt"')));
  assert.equal(pages.length, 3);
  assert.equal(pages.flatMap(page => page.glyphs.map(g => g.unicode)).join(""), content.join("") + "After");
  for (const [index, page] of pages.entries()) {
    near(page.glyphs[0]!.matrix[4], 57.4 + (index === 0 ? 12 : 0));
    assert.equal(lines(page).filter(line => line.y1 === line.y2).length, 2);
    for (const line of lines(page)) assert.ok(Math.max(line.y1, line.y2) <= page.height - 54);
  }
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Single paragraphs and canonical
// controls split at Line13 render identically in the reference at 72/144 DPI.
const fragments: {name: string; single: Record<string, string>; split: Record<string, string>;
  pages: {text: string; baselines: number[]; horizontal: number[][]}[]}[] = JSON.parse(gunzipSync(await readFile(new URL("./fixtures/odt-border-fragments.json.gz", import.meta.url))).toString());
for (const sample of fragments) it(`closes and restarts ${sample.name} paragraph borders on every recorded WASM page fragment`, async () => {
  const pages = await convert(createStoredZipArchive(Object.fromEntries(Object.entries(sample.single).map(([name, value]) => [name, encode(value)]))));
  const control = await convert(createStoredZipArchive(Object.fromEntries(Object.entries(sample.split).map(([name, value]) => [name, encode(value)]))));
  assert.equal(pages.length, 2);
  assert.equal(control.length, 2);
  for (const [index, page] of pages.entries()) {
    const expected = sample.pages[index]!;
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    const baselines = [...new Set(page.glyphs.map(glyph => page.height - glyph.baselineY))];
    assert.equal(baselines.length, expected.baselines.length);
    baselines.forEach((value, i) => near(value, expected.baselines[i]!));
    const horizontal = lines(page).filter(line => line.y1 === line.y2);
    assert.equal(horizontal.length, expected.horizontal.length);
    horizontal.forEach((line, i) => {
      const [x1, y1, x2, y2, width] = expected.horizontal[i]!;
      near(Math.min(line.x1, line.x2), Math.min(x1!, x2!));
      near(Math.max(line.x1, line.x2), Math.max(x1!, x2!));
      near(line.y1, y1!); near(line.y2, y2!); near(line.width, width!);
    });
    for (const [i, line] of lines(page).entries()) {
      assert.deepEqual(line.color, {r: 0.8, g: 0, b: 0});
      assert.ok(Math.min(line.y1, line.y2) >= 24);
      assert.ok(Math.max(line.y1, line.y2) <= 216);
      assert.deepEqual(page.paths[i]!.dashArray ?? [], sample.name === "dashed" ? [8, 2.5] : []);
    }
    // Compare semantic paint geometry, allowing the reference's unrelated
    // glyph-origin and inclusive-width rounding differences above.
    assert.deepEqual(page.paths, control[index]!.paths);
    assert.deepEqual(page.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]),
      control[index]!.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]));
  }
});

for (const [name, width, color, x, y, expected] of [
  ["paragraph-double", 0.65, {r: 1, g: 0, b: 0}, 62.05, 73.2, [
    [54, 54.35, 557.95, 54.35], [55.3, 55.65, 556.65, 55.65],
    [557.65, 54, 557.65, 83.65], [556.35, 55.3, 556.35, 82.35],
    [557.95, 83.35, 54, 83.35], [556.65, 82.05, 55.3, 82.05],
    [54.35, 83.65, 54.35, 54], [55.65, 82.35, 55.65, 55.3]
  ]],
  ["paragraph-double-bottom3", 1, {r: 0, g: 0, b: 1}, 60.1, 71.25, [
    [557.95, 82.25, 54, 82.25], [557.95, 80.25, 54, 80.25]
  ]]
] as const) it(`matches recorded LibreOffice WASM ${name} bands and corners (command)`, async () => {
  // @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0,
  // core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. A 2pt authored
  // double border has three 13-twip bands, including the unpainted gap.
  const pages = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-paragraph-borders/${name}.odt`, import.meta.url))), "command");
  assert.equal(pages.length, 1);
  const page = pages[0]!;
  assert.equal(page.images.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Paragraph border");
  near(page.glyphs[0]!.matrix[4], x); near(page.height - page.glyphs[0]!.baselineY, y);
  assert.equal(page.paths.length, expected.length);
  lines(page).forEach((line, index) => {
    [line.x1, line.y1, line.x2, line.y2].forEach((value, axis) => near(value, expected[index]![axis]!));
    assert.ok(Math.abs(line.width - width) < 0.001);
    assert.deepEqual(line.color, color);
    assert.ok(!page.paths[index]!.dashArray?.length);
  });
});
it("inherits double bands through cached styles, side resets and multiline paragraphs", async () => {
  const parent = style("Double", 'fo:border="2pt double #ff0000" fo:padding="6pt" style:join-border="false"');
  const child = style("ChildDouble", 'fo:border-bottom="3pt solid #0000ff" fo:border-right="none"', "Double");
  const off = style("OffDouble", 'fo:border="none" fo:padding="0pt"', "Double");
  const body = '<text:p text:style-name="Double">Alpha<text:line-break/>Beta</text:p><text:p text:style-name="ChildDouble">C</text:p><text:p text:style-name="ChildDouble">D</text:p><text:p text:style-name="OffDouble">After</text:p>';
  const page = (await convert(document(body, parent + child + off)))[0]!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AlphaBetaCDAfter");
  for (const index of [0, 5, 9, 10]) near(page.glyphs[index]!.matrix[4], 62.05);
  near(page.glyphs[11]!.matrix[4], 54);
  const double = page.paths.filter(path => path.strokeColor?.r === 1), solid = page.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(double.length, 20); assert.equal(solid.length, 2);
  for (const path of double) assert.ok(Math.abs(path.strokeWidth - 0.65) < 0.001);
  for (const path of solid) near(path.strokeWidth, 3);
  const sides = lines(page).filter(line => line.x1 === line.x2).slice(0, 8);
  for (let side = 0; side < 4; side++) {
    near(Math.max(sides[side]!.y1, sides[side]!.y2), Math.min(sides[side + 4]!.y1, sides[side + 4]!.y2));
    near(sides[side]!.x1, sides[side + 4]!.x1);
  }
});

it("keeps double paragraph borders separate from table, page and presentation borders", () => {
  const attributes = new Map([["border", "2pt double #ff0000"]]);
  for (const kind of ["table", "page", "presentation"] as const) {
    assert.throws(() => odfBorders(attributes, kind), {message: "Unsupported ODF cell border"});
  }
});
it("uses the rounded double-border total for text insets", async () => {
  const body = '<text:p text:style-name="Border">Body</text:p>';
  const solid = (await convert(document(body, style("Border", 'fo:border="2pt solid #ff0000" fo:padding="6pt"'))))[0]!;
  const double = (await convert(document(body, style("Border", 'fo:border="2pt double #ff0000" fo:padding="6pt"'))))[0]!;
  assert.ok(Math.abs(solid.glyphs[0]!.matrix[4] - double.glyphs[0]!.matrix[4] - 0.05) < 0.001);
  assert.ok(Math.abs(double.glyphs[0]!.baselineY - solid.glyphs[0]!.baselineY - 0.05) < 0.001);
});

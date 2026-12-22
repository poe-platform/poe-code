import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-body-ligatures.json" with {type: "json"};
import paintReference from "./fixtures/docx-ligature-paint.json" with {type: "json"};

const literal = "staff often left office fluff";
const encode = (text: string) => new TextEncoder().encode(text);
function document(text: string | [string, string][] = literal, family = "Calibri", size = 12, kern?: number, split = false, width = 12240) {
  const properties = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}`;
  return createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'),
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>'
      + (typeof text === "string" ? (split ? [...text] : [text]).map(value => [value, ""]) : text).map(([value, extra]) => `<w:r><w:rPr>${properties}${extra}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`).join("")
      + `</w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)
  });
}
async function convert(input: Uint8Array, sync = false) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), sync ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Compact actual LibreOffice WASM 24.8.8 evidence, Matbee converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Font subset IDs are not stable;
// compare source clusters and every recorded glyph origin.
for (const sync of [false, true]) for (const expected of reference) it(`${sync ? "synchronous" : "retained"} Latin ligatures: ${expected.id}`, async () => {
  const pdf = await convert(document(literal, expected.family, expected.size, expected.mode === "kern-off" ? 0 : expected.mode === "kern-large" ? 1998 : undefined), sync);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), literal);
  assert.deepEqual(glyphs.map(g => g.unicode), expected.clusters);
  assert.ok(glyphs.every(g => g.fontName === (expected.family === "Calibri" ? "Carlito-Regular" : "LiberationSans") && g.fontSize === expected.size));
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - expected.x[0]!) < 0.0001);
  assert.ok(Math.abs(glyphs[0]!.baselineY - (792 - expected.y)) < 0.0001);
  for (const [i, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - expected.x[i]!) < 0.0001,
    `glyph ${i} (${glyph.unicode}) x: ${glyph.matrix[4]} != ${expected.x[i]}`);
  if (expected.family === "Calibri" && !sync) {
    const control = await convert(document(literal, expected.family, expected.size, expected.mode === "kern-off" ? 0 : expected.mode === "kern-large" ? 1998 : undefined), true);
    const wanted = control.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => g.unicode), wanted.map(g => g.unicode));
    for (const [i, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - wanted[i]!.matrix[4]) < 0.000001);
  }
});

for (const sync of [false, true]) for (const expected of paintReference)
it(`matches recorded ligature paint: ${expected.id}, sync ${sync}`, async () => {
  const pdf = await convert(document([[expected.text, expected.face === "bolditalic" ? "<w:b/><w:i/>" : ""]],
    "Calibri", expected.size, expected.mode === "kern-off" ? 0 : undefined), sync);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.text);
  assert.deepEqual(glyphs.map(g => g.unicode), expected.clusters);
  for (const [i, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName, expected.face === "bolditalic" ? "Carlito-BoldItalic" : "Carlito-Regular");
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x[i]!) < 0.0001, `glyph ${i} (${glyph.unicode})`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.0001);
  }
});

// Recorded WASM controls suppress optional ligatures for either tracking sign,
// independently of pair kerning. Zero tracking still admits the original clusters.
for (const sync of [false, true]) for (const [family, kern] of [["Calibri", undefined], ["Calibri", 0], ["Arial", undefined]] as const) for (const spacing of [-20, 0, 20])
it(`ligatures respect tracking ${spacing}, ${family}, kern ${kern ?? "default"}, sync ${sync}`, async () => {
  const pdf = await convert(document([[literal, `<w:spacing w:val="${spacing}"/>`]], family, 24, kern), sync);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), literal);
  assert.deepEqual(glyphs.map(g => g.unicode), spacing || family === "Arial" ? [...literal] : reference.find(row => row.id === "Calibri-24-default")!.clusters);
  assert.ok(glyphs.every(g => g.fontName === (family === "Calibri" ? "Carlito-Regular" : "LiberationSans") && g.fontSize === 24));
  assert.ok(glyphs.every(g => Math.abs(g.baselineY - (792 - (family === "Calibri" ? 95.3 : 94.55))) < 0.0001));
});

for (const sync of [false, true]) for (const kern of [undefined, 0]) for (const spacing of [-20, 20]) it(`keeps unspaced ligatures in mixed tracking ${spacing}, kern ${kern ?? "default"}, sync ${sync}`, async () => {
  const input = document([["office ", `<w:spacing w:val="${spacing}"/>`], ["office ", '<w:spacing w:val="0"/>'],
    ["office ", `<w:spacing w:val="${-spacing}"/>`], ["office", ""]], "Calibri", 24, kern);
  const glyphs = (await convert(input, sync)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), [..."office ", "o", "ffi", "c", "e", " ", ..."office ", "o", "ffi", "c", "e"]);
  assert.ok(glyphs.every(g => g.baselineY === glyphs[0]!.baselineY));
});

// Recorded WASM also suppresses optional clusters for just one twip of spacing
// in every bundled Carlito face. Zero spacing retains the same Latin clusters.
for (const sync of [false, true]) for (const [face, properties] of [["Regular", ""], ["Bold", "<w:b/>"], ["Italic", "<w:i/>"], ["BoldItalic", "<w:b/><w:i/>"]] as const)
for (const spacing of [-1, 0, 1]) it(`one-twip tracking ${spacing} in ${face}, sync ${sync}`, async () => {
  const pdf = await convert(document([[literal, `${properties}<w:spacing w:val="${spacing}"/>`]], "Calibri", 24), sync);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), spacing ? [...literal] : reference.find(row => row.id === "Calibri-24-default")!.clusters);
  assert.ok(glyphs.every(g => g.fontName === `Carlito-${face}` && g.fontSize === 24));
});

for (const sync of [false, true]) it(`keeps ligatures across equivalent run splits and wraps by shaped width, sync ${sync}`, async () => {
  const whole = await convert(document(literal.repeat(3), "Calibri", 12, 0, false, 4500), sync);
  const split = await convert(document(literal.repeat(3), "Calibri", 12, 0, true, 4500), sync);
  const metrics = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: g.baselineY, font: g.fontName, size: g.fontSize}));
  assert.deepEqual(metrics(split), metrics(whole));
  const glyphs = whole.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
  assert.equal(glyphs.filter(g => g.unicode === "ffi").length, 3);
});

it("streams a retained Latin paragraph beyond the synchronous shaper ceiling", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  PagedStorage.prototype.read = async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  };
  PagedStorage.prototype.write = async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  };
  t.after(() => {PagedStorage.prototype.read = read; PagedStorage.prototype.write = write;});
  const text = (literal + " ").repeat(2300).trimEnd();
  assert.ok(text.length > 65536);
  const pdf = await convert(document(text, "Calibri", 12, 0));
  let actual = "", ligatures = 0;
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    actual += glyphs.map(g => g.unicode).join("");
    ligatures += glyphs.filter(g => g.unicode === "ffi").length;
  }
  assert.equal(actual.replaceAll(" ", ""), text.replaceAll(" ", ""));
  assert.equal(ligatures, 2300);
});

for (const repeats of [9362, 9400]) it(`keeps synchronous ligatures across the paragraph limit (${repeats})`, async () => {
  // Recorded LibreOffice WASM: both documents preserve every word and form
  // one ffi per office on 15 pages, on either side of 65536 characters.
  const text = "office ".repeat(repeats).trimEnd();
  const pdf = await convert(document(text, "Calibri", 12, 0), true);
  assert.equal(pdf.pageCount, 15);
  let actual = "", ligatures = 0;
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    ligatures += glyphs.filter(g => g.unicode === "ffi").length;
    assert.ok(glyphs.every(g => g.fontName === "Carlito-Regular" && g.fontSize === 12));
    actual += glyphs.map(g => g.unicode).join("");
  }
  assert.equal(actual.replaceAll(" ", ""), text.replaceAll(" ", ""));
  assert.equal(ligatures, repeats);
});

it("paints a condensed synchronous line in bounded ligature segments", async () => {
  const text = "office ".repeat(9400).trimEnd();
  const pdf = await convert(document([[text, '<w:w w:val="1"/>']], "Calibri", 1, 0), true);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  assert.equal(glyphs.filter(g => g.unicode === "ffi").length, 9400);
  // The display list reports the horizontally scaled size, as for a short
  // condensed control; the vertical text matrix retains the authored 1pt.
  assert.ok(glyphs.every(g => g.fontName === "Carlito-Regular" && g.fontSize === 0.01 && g.matrix[0] === 0.01 && g.matrix[3] === 1));
});

it("preserves synchronous link annotations in a long ligature paragraph", async () => {
  const prefix = "office ".repeat(9400), uri = "https://example.org/open";
  const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const pdf = await convert(createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run(prefix + "office Before ")}<w:hyperlink r:id="link">${run("open")}</w:hyperlink>${run(" after")}</w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${uri}" TargetMode="External"/></Relationships>`)
  }), true);
  const displays = pdf.getPages().map(page => page.evaluateDisplayList());
  assert.equal(displays.flatMap(display => display.annotations).length, 1);
  let linked = "", actual = "";
  for (const display of displays) for (const glyph of display.glyphs) {
    actual += glyph.unicode;
    if (display.annotations.some(annotation => annotation.uri === uri
      && (glyph.bbox[0] + glyph.bbox[2]) / 2 > annotation.rect[0] && (glyph.bbox[0] + glyph.bbox[2]) / 2 < annotation.rect[2]
      && (glyph.bbox[1] + glyph.bbox[3]) / 2 > annotation.rect[1] && (glyph.bbox[1] + glyph.bbox[3]) / 2 < annotation.rect[3])) linked += glyph.unicode;
  }
  assert.equal(linked, "open");
  assert.equal(actual.replaceAll(" ", ""), (prefix + "office Before open after").replaceAll(" ", ""));
});

it("preserves successful oversized synchronous text without optional ligatures", async () => {
  const text = "plain ".repeat(11000).trimEnd();
  const pdf = await convert(document(text, "Calibri", 12, 0), true);
  let actual = "";
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(g => g.unicode.length === 1));
    actual += glyphs.map(g => g.unicode).join("");
  }
  assert.equal(actual.replaceAll(" ", ""), text.replaceAll(" ", ""));
});

for (const sync of [false, true]) it(`keeps first-character color on a cross-color ligature, sync ${sync}`, async () => {
  const pdf = await convert(document([["of", ""], ["fice", '<w:color w:val="FF0000"/>']], "Calibri", 12, 0), sync);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), ["o", "ffi", "c", "e"]);
  assert.notDeepEqual(glyphs[1]!.color, glyphs[2]!.color);
});

it("preserves rotated ligature text and the following baseline", async () => {
  const input = document([["office", '<w:eastAsianLayout w:vert="1"/>'], [" after", ""]]);
  const command = await convert(input), sync = await convert(input, true);
  const actual = command.getPage(0).evaluateDisplayList().glyphs, expected = sync.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(actual.map(g => g.unicode), expected.map(g => g.unicode));
  assert.ok(actual.some(g => g.unicode === "ffi"));
  for (const [index, glyph] of actual.entries()) {
    assert.equal(glyph.fontName, expected[index]!.fontName);
    for (const [i, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - expected[index]!.matrix[i]!) < 0.000001);
  }
});

for (const color of [false, true]) for (const failure of ["limit", "cancel"] as const) it(`keeps ligature output atomic on ${failure}, color ${color}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = color ? document([["of", ""], ["fice", '<w:color w:val="FF0000"/>']]) : document(), previous = encode("previous PDF"), controller = new AbortController();
  const reason = new Error("cancel ligature publication");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel") fs.publish = async (parent, name, chunks, options) => publish(parent, name,
      (async function* () {for await (const bytes of chunks) {controller.abort(reason); yield bytes;}})(), options);
    await assert.rejects(async () => createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "limit" ? /limit/i : (error: unknown) => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

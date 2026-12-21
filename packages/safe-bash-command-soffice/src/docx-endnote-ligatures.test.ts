import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/docx-endnote-ligatures.json" with {type: "json"};
import bodyReference from "./fixtures/docx-body-ligatures.json" with {type: "json"};

const literal = "staff often left office fluff";
const encode = (text: string) => new TextEncoder().encode(text);
function document(text: string | [string, string][] = literal, family = "Calibri", size = 12, kern?: number, spacing = 0, width = 12240) {
  const properties = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${spacing ? `<w:spacing w:val="${spacing}"/>` : ""}${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}`;
  return createStoredZipArchive({
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="endnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>'),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'),
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>'
      + `<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
    "word/endnotes.xml": encode('<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:id="1"><w:p>'
      + (typeof text === "string" ? [[text, ""]] : text).map(([value, extra]) => `<w:r><w:rPr>${properties}${extra}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`).join("")
      + '</w:p></w:endnote></w:endnotes>')
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8, Matbee converter 2.7.2. Compare source
// clusters, labels and baselines; fractional horizontal paint residuals remain.
for (const expected of reference) it(`retained endnote ligatures: ${expected.id}`, async () => {
  const pdf = await convert(document(literal, expected.family, expected.size, expected.kern ?? undefined, expected.spacing));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(glyphs.map(g => g.unicode).join(""), `Bodyii${literal}`);
  assert.deepEqual(glyphs.map(g => g.unicode), expected.clusters);
  const label = glyphs[5]!, note = glyphs.slice(6);
  assert.deepEqual([label.unicode, label.fontName, label.fontSize], ["i", "Carlito-Regular", 11]);
  assert.ok(Math.abs(label.matrix[4] - expected.labelX) < 0.0001);
  assert.ok([label, ...note].every(g => Math.abs(792 - g.baselineY - expected.noteY) < 0.0001));
  assert.ok(note.every(g => g.fontName === (expected.family === "Calibri" ? "Carlito-Regular" : "LiberationSans") && g.fontSize === expected.size));
  if (expected.family === "Calibri" && !expected.spacing) {
    // The note's generated-label origin retains its separate residual; only
    // relative glyph paint shares the ordinary body reference.
    assert.ok(Math.abs(note[0]!.matrix[4] - 74.6244140625) < 0.000001);
    const positions = bodyReference.find(row => row.family === expected.family && row.size === expected.size
      && row.mode === (expected.kern === 0 ? "kern-off" : "default"))!.x;
    for (const [i, glyph] of note.entries()) assert.ok(Math.abs(glyph.matrix[4] - note[0]!.matrix[4] - (positions[i]! - positions[0]!)) < 0.0001);
  }
});

for (const spacing of [-20, 20]) it(`keeps endnote ligatures local to untracked runs (${spacing})`, async () => {
  const pdf = await convert(document([["office ", `<w:spacing w:val="${spacing}"/>`], ["office ", ""],
    ["office ", `<w:spacing w:val="${-spacing}"/>`], ["office", ""]], "Calibri", 24, 0));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.slice(6);
  assert.deepEqual(glyphs.map(g => g.unicode), [..."office ", "o", "ffi", "c", "e", " ", ..."office ", "o", "ffi", "c", "e"]);
  assert.ok(glyphs.every(g => g.baselineY === glyphs[0]!.baselineY));
});

it("keeps equivalent endnote runs together across wrapping without merging paint boundaries", async () => {
  const text = (literal + " ").repeat(3).trimEnd();
  const whole = await convert(document(text, "Calibri", 12, 0, 0, 4500));
  const split = await convert(document([...text].map(char => [char, ""]), "Calibri", 12, 0, 0, 4500));
  const metrics = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: g.baselineY, font: g.fontName, size: g.fontSize}));
  assert.deepEqual(metrics(split), metrics(whole));
  const glyphs = whole.getPage(0).evaluateDisplayList().glyphs.slice(6);
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
  assert.equal(glyphs.filter(g => g.unicode === "ffi").length, 3);
  const colored = (await convert(document([["of", ""], ["fice", '<w:color w:val="FF0000"/>']], "Calibri", 12, 0))).getPage(0).evaluateDisplayList().glyphs.slice(6);
  assert.deepEqual(colored.map(g => g.unicode), ["o", "f", "fi", "c", "e"]);
  assert.notDeepEqual(colored[1]!.color, colored[2]!.color);
});

it("streams a ligature endnote beyond the paragraph shaper ceiling with bounded I/O", async t => {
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
  assert.ok(pdf.pageCount > 1);
  let actual = "", ligatures = 0;
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    actual += glyphs.map(g => g.unicode).join("");
    ligatures += glyphs.filter(g => g.unicode === "ffi").length;
  }
  assert.equal(actual.replaceAll(" ", ""), `Bodyii${text.replaceAll(" ", "")}`);
  assert.equal(ligatures, 2300);
});

for (const failure of ["limit", "cancel"] as const) it(`keeps endnote ligature publication atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(), previous = encode("previous PDF"), controller = new AbortController();
  const reason = new Error("cancel endnote publication");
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

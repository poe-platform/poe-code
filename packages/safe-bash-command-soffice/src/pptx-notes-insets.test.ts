import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const zero = 'lIns="0" tIns="0" rIns="0" bIns="0"';
const run = (text: string, size = 18) => `<a:r><a:rPr sz="${size * 100}"/><a:t>${text}</a:t></a:r>`;
const rel = (type: string, target: string) => encode(`<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`);
function deck(body: string, master = "", paragraphs = `<a:p>${run("SPEAKER marker")}</a:p>`) {
  const shape = (type: string, properties: string, text = "") => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr ${properties}/>${text}</p:txBody></p:sp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld/>'),
    "ppt/slides/_rels/slide1.xml.rels": rel("notesSlide", "../notesSlides/notes.xml"),
    "ppt/notesSlides/notes.xml": encode(`<p:notes><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="3810000"/><a:ext cx="5080000" cy="2540000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr ${body}/>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`),
    "ppt/notesSlides/_rels/notes.xml.rels": rel("notesMaster", "../notesMasters/master.xml"),
    "ppt/notesMasters/master.xml": encode(`<p:notesMaster><p:cSld><p:spTree>${shape("sldImg", 'lIns="999999"')}${shape("body", master)}</p:spTree></p:cSld></p:notesMaster>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", 'pdf:impress_pdf_Export:{"ExportNotesPages":true,"ExportOnlyNotesPages":true}', "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
function label(glyphs: readonly PdfPlacedGlyph[], text: string) {
  const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(text);
  assert.ok(offset >= 0, `missing ${text}`);
  return glyphs.slice(offset, offset + text.length);
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.02, `${actual} should be ${expected}`);
}
for (const route of ["command", "file"] as const) for (const [name, x, size] of [["left", 72, 18], ["inset36", 108, 18], ["size24", 72, 24]] as const)
  it(`honors the supplied notes inset and size control ${name} (${route})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/notes-insets/${name}.pptx`, import.meta.url)));
    const display = await convert(input, route), speaker = label(display.glyphs, "SPEAKER marker");
    // Supplied LibreOffice WASM: x=72/108pt and zero-inset 18pt baseline=402.009pt.
    near(speaker[0]!.matrix[4], x);
    near(speaker[0]!.baselineY, 720 - 300 - size);
    assert.ok(speaker.every(glyph => glyph.fontSize === size));
    assert.ok(label(display.glyphs, "SLIDE marker").every(glyph => glyph.fontSize === 9));
    assert.ok(display.paths.some(path => path.strokeColor && path.segments.some(segment =>
      segment.kind === "rect" && segment.x === 90 && segment.y === 396 && segment.width === 360 && segment.height === 270)));
  });

it("inherits each missing inset and lets explicit zero override the notes master", async () => {
  const master = 'lIns="457200" tIns="254000" rIns="3810000" bIns="457200"';
  const inherited = (await convert(deck("", master))).glyphs;
  const explicit = (await convert(deck(master))).glyphs;
  assert.deepEqual(inherited, explicit);
  near(inherited[0]!.matrix[4], 108);
  near(inherited[0]!.baselineY, 382);
  assert.ok(label(inherited, "marker")[0]!.baselineY < inherited[0]!.baselineY, "inherited right inset wraps the text");
  const override = (await convert(deck('lIns="0" tIns="0"', master))).glyphs;
  near(override[0]!.matrix[4], 72);
  near(override[0]!.baselineY, 402);
  assert.ok(label(override, "marker")[0]!.baselineY < override[0]!.baselineY, "overriding left/top retains inherited right inset");
});

it("uses the right inset to wrap without shifting the left edge", async () => {
  const wide = (await convert(deck(zero))).glyphs;
  const narrow = (await convert(deck('lIns="0" tIns="0" rIns="3810000" bIns="0"'))).glyphs;
  near(label(wide, "marker")[0]!.baselineY, wide[0]!.baselineY);
  assert.ok(label(narrow, "marker")[0]!.baselineY < narrow[0]!.baselineY);
  near(narrow[0]!.matrix[4], 72);
  near(label(narrow, "marker")[0]!.matrix[4], 72);
});

for (const [anchor, shift] of [["b", 36], ["ctr", 18], ["t", 0]] as const)
  it(`applies bottom inset to ${anchor}-anchored wrapped, mixed-size notes`, async () => {
    const paragraphs = `<a:p>${run("SPEAKER marker")}</a:p><a:p>${run("Last", 24)}</a:p>`;
    const properties = `lIns="0" tIns="0" rIns="3810000" anchor="${anchor}"`;
    const base = (await convert(deck(`${properties} bIns="0"`, "", paragraphs))).glyphs;
    const inset = (await convert(deck('bIns="457200"', properties, paragraphs))).glyphs;
    assert.equal(base.length, inset.length);
    for (const [index, glyph] of inset.entries()) {
      near(glyph.baselineY - base[index]!.baselineY, shift);
      near(glyph.matrix[4], base[index]!.matrix[4]);
      assert.equal(glyph.fontSize, base[index]!.fontSize);
    }
    assert.ok(label(base, "marker")[0]!.baselineY < base[0]!.baselineY);
    assert.ok(label(base, "Last")[0]!.baselineY < label(base, "marker")[0]!.baselineY);
    if (anchor === "b") near(label(inset, "Last")[0]!.baselineY - 24 / 5, 720 - 500 + 36);
  });

it("retains DrawingML default insets when neither notes nor master author them", async () => {
  const glyphs = (await convert(deck(""))).glyphs;
  near(glyphs[0]!.matrix[4], 79.2);
  near(glyphs[0]!.baselineY, 398.4);
});

it("inherits bottom padding and anchoring while allowing local zero and top overrides", async () => {
  const master = 'lIns="0" tIns="0" rIns="0" bIns="457200" anchor="b"';
  const inherited = (await convert(deck("", master))).glyphs;
  near(inherited[0]!.baselineY - 18 / 5, 256);
  const zeroBottom = (await convert(deck('bIns="0"', master))).glyphs;
  near(zeroBottom[0]!.baselineY - 18 / 5, 220);
  const top = (await convert(deck('anchor="t"', master))).glyphs;
  near(top[0]!.baselineY, 402);
});

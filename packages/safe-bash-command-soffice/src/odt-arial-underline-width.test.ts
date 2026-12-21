import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-arial-underline-width.json" with {type: "json"};

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const underline = 'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto"';
function fixture(sample: typeof reference[number], enabled = true, mode = "whole", family = "Arial") {
  const decoration = enabled ? underline : "";
  const span = (value: string) => `<text:span text:style-name="T1">${value}</text:span>`;
  const selected = mode.includes("split") ? [...sample.text].map(span).join("") : span(sample.text);
  const content = mode.startsWith("neighbor") ? `Before${selected}After`
    : mode === "inherited" ? sample.text : mode === "nested" ? span(selected) : selected;
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties/></style:style><style:style style:name="T1" style:family="text"><style:text-properties ${decoration}/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${content}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${sample.size}pt" fo:font-weight="${sample.face.includes("bold") ? "bold" : "normal"}" fo:font-style="${sample.face.includes("italic") ? "italic" : "normal"}" fo:color="#3466A3" ${mode === "inherited" ? decoration : ""}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="0.75in" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
  });
}

async function render(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

function check(display: Awaited<ReturnType<typeof render>>, sample: typeof reference[number], enabled = true) {
  assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of display.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} x`);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.0001, `glyph ${index} y`);
  }
  const outlines = display.glyphs.map(g => g.outline?.segments.map(s => Object.fromEntries(Object.entries(s).map(([key, value]) =>
    [key, typeof value === "number" ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
  assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
  assert.equal(display.paths.length, enabled ? 1 : 0);
  if (!enabled) return;
  const path = display.paths[0]!, [start, end] = path.segments;
  assert.equal(path.segments.length, 2);
  assert.ok(start?.kind === "move" && end?.kind === "line");
  for (const [actual, expected] of [[start.x, sample.line.start[0]!], [end.x, sample.line.end[0]!],
    [792 - start.y, sample.line.start[1]!], [792 - end.y, sample.line.end[1]!], [path.strokeWidth, sample.line.width]])
    assert.ok(Math.abs(actual! - expected!) < 0.0001, `stroke ${actual}, expected ${expected}`);
  assert.deepEqual(path.strokeColor, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev
// 24.8.8.0.0 Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// 48 pages: four faces × three sizes × two words × plain/single underline.
// Each pair shares the independent glyph trace and embedded-font outlines.
// Only the two 12.5pt bold long-word underlines crossed a device-width boundary.
for (const sample of reference) for (const enabled of [false, true])
it(`matches recorded Arial ${sample.face} ${sample.size}pt ${sample.text} ${enabled ? "underline" : "plain"}`, async () => {
  check(await render(fixture(sample, enabled)), sample, enabled);
});

for (const sample of reference.filter(s => s.size === 12.5 && s.text === "TestMiddleEnd" && s.face.includes("bold")))
for (const family of ["Arial", "Helvetica", "Liberation Sans"])
it(`keeps ${family} ${sample.face} physical underline width through splits, inheritance and neighbors`, async () => {
  for (const mode of ["whole", "split", "nested", "inherited"]) check(await render(fixture(sample, true, mode, family)), sample);
  const whole = await render(fixture(sample, true, "neighbor", family));
  const split = await render(fixture(sample, true, "neighbor-split", family));
  assert.deepEqual(split.paths, whole.paths, "equivalent spans join one selection stroke");
  assert.deepEqual(split.images, whole.images);
  assert.equal(split.glyphs.length, whole.glyphs.length);
  for (const [index, glyph] of split.glyphs.entries()) {
    const wanted = whole.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color],
      [wanted.unicode, wanted.fontName, wanted.fontSize, wanted.color]);
    glyph.matrix.forEach((value, axis) => assert.ok(Math.abs(value - wanted.matrix[axis]!) < 1e-9));
    assert.ok(Math.abs(glyph.advanceWidth - wanted.advanceWidth) < 1e-9);
    assert.equal(glyph.baselineY, wanted.baselineY);
  }
  assert.equal(whole.glyphs.map(g => g.unicode).join(""), "BeforeTestMiddleEndAfter");
  assert.equal(whole.paths.length, 1);
  const [start, end] = whole.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - whole.glyphs[6]!.matrix[4]) < 0.0001);
  assert.ok(Math.abs(end.x - start.x - (sample.line.end[0]! - sample.line.start[0]!)) < 0.0001, "neighboring selection has the same physical width");
  assert.equal(whole.paths[0]!.strokeWidth, 0.7);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps physical-width correction atomic on ${failure}`, async () => {
  const sample = reference.find(s => s.size === 12.5 && s.face === "bold" && s.text === "TestMiddleEnd")!;
  const input = fixture(sample), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel physical underline");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

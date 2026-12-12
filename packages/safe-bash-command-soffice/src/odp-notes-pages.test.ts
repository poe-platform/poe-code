import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/notes-pages/notes.odp", import.meta.url)));
const enabled = {ExportNotesPages: {type: "boolean", value: "true"}};
const only = {...enabled, ExportOnlyNotesPages: {type: "boolean", value: "true"}};
async function convert(filter: Record<string, unknown>, failure?: "limit" | "abort", input: Uint8Array = fixture) {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odp", input);
    if (failure) await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "abort") controller.abort();
    let stderr = "";
    const execute = async () => createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", `pdf:impress_pdf_Export:${JSON.stringify(filter)}`, "/input.odp"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure) {
      await assert.rejects(execute, failure === "limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } else assert.equal((await execute()).exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return failure ? undefined : PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

for (const filter of [{}, {ExportNotesPages: false}, {ExportNotesPages: {type: "boolean", value: "false"}}, {ExportOnlyNotesPages: true}])
  it(`excludes ODP speaker notes by default: ${JSON.stringify(filter)}`, async () => {
    const pdf = (await convert(filter))!;
    assert.equal(pdf.pageCount, 2);
    for (let i = 0; i < 2; i++) {
      assert.equal(pdf.getPage(i).extractText().trim(), `SLIDE ${i + 1}`);
      assert.equal(pdf.getPage(i).width, 720); assert.equal(pdf.getPage(i).height, 540);
    }
  });

for (const notesOnly of [false, true]) it(`exports distinct portrait ODP notes in WASM order (only=${notesOnly})`, async () => {
  const pdf = (await convert(notesOnly ? only : enabled))!;
  assert.equal(pdf.pageCount, notesOnly ? 2 : 4);
  for (let i = 0; i < 2; i++) {
    if (!notesOnly) {
      assert.equal(pdf.getPage(i).extractText().trim(), `SLIDE ${i + 1}`);
      assert.equal(pdf.getPage(i).width, 720); assert.equal(pdf.getPage(i).height, 540);
    }
    const notes = pdf.getPage(i + (notesOnly ? 0 : 2));
    assert.equal(notes.width, 612); assert.equal(notes.height, 792);
    assert.equal(notes.extractText().trim(), `SPEAKER NOTE ${i + 1}`);
  }
});
for (const failure of ["limit", "abort"] as const) it(`preserves ODP source and existing output on ${failure}`, async () => {
  await convert(enabled, failure);
});

it("uses the notes master layout and keeps an empty notes page for a slide without notes", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const input = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.presentation"),
    "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:presentation><draw:page draw:master-page-name="Default"><presentation:notes><text:p>Actual notes</text:p></presentation:notes></draw:page><draw:page draw:master-page-name="Default"/></office:presentation></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Notes"><style:page-layout-properties fo:page-width="600pt" fo:page-height="800pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default"><presentation:notes style:page-layout-name="Notes"><text:p>MASTER PROMPT</text:p></presentation:notes></style:master-page></office:master-styles></office:document-styles>`)
  });
  const pdf = (await convert({ExportNotesPages: true, ExportOnlyNotesPages: true}, undefined, input))!;
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).extractText().trim(), "Actual notes");
  assert.equal(pdf.getPage(1).extractText().trim(), "");
  for (let i = 0; i < 2; i++) {
    assert.equal(pdf.getPage(i).width, 600); assert.equal(pdf.getPage(i).height, 800);
  }
});

// Recorded LibreOffice WASM 24.8 output: select slides separately in each pass.
const rangeFixture = new Uint8Array(readFileSync(new URL("./fixtures/notes-pages/range.odp", import.meta.url)));
for (const mode of ["slides", "both", "notes"] as const)
for (const [range, order] of [["", [1, 2, 3]], ["2", [2]], ["1,3", [1, 3]], ["3,1", [3, 1]]] as const)
  it(`preserves ODP page selection and dimensions (${mode}, range=${range || "all"})`, async () => {
    const filter = mode === "both" ? enabled : mode === "notes" ? only : {};
    const pdf = (await convert({...filter, PageRange: {type: "string", value: range}}, undefined, rangeFixture))!;
    const passes = mode === "both" ? ["slides", "notes"] : [mode];
    assert.equal(pdf.pageCount, order.length * passes.length);
    for (const [pass, kind] of passes.entries()) for (const [index, slide] of order.entries()) {
      const page = pdf.getPage(pass * order.length + index);
      assert.equal(page.extractText().trim(), `${kind === "notes" ? "SPEAKER NOTE" : "SLIDE"} ${slide}`);
      assert.deepEqual([page.width, page.height], kind === "notes" ? [612, 792] : [720, 540]);
    }
  });
for (const kind of ["missing-note", "no-notes", "empty-notes"]) for (const notesOnly of [false, true])
  it(`renders default slide previews for ${kind} (only=${notesOnly})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/notes-pages/odp-notes-next-${kind}.odp`, import.meta.url)));
    const pdf = (await convert(notesOnly ? only : enabled, undefined, input))!;
    assert.equal(pdf.pageCount, notesOnly ? 3 : 6);
    for (let i = 0; i < 3; i++) {
      const page = pdf.getPage(i + (notesOnly ? 0 : 3));
      const preview = kind === "no-notes" || kind === "missing-note" && i === 1;
      assert.equal(page.extractText().trim(), preview ? `SLIDE ${i + 1}` : kind === "empty-notes" ? "" : `SPEAKER NOTE ${i + 1}`);
      assert.deepEqual([page.width, page.height], [612, 792]);
      if (preview) {
        // Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2).
        const glyph = page.evaluateDisplayList().glyphs[0]!;
        assert.ok(Math.abs(glyph.matrix[4] - 151.483) < 0.1, `x=${glyph.matrix[4]}`);
        assert.ok(Math.abs(page.height - glyph.baselineY - 110.693) < 0.1, `y=${page.height - glyph.baselineY}`);
        assert.ok(Math.abs(glyph.fontSize - 9.893) < 0.1);
      }
    }
    const slides = (await convert({}, undefined, input))!;
    assert.equal(slides.pageCount, 3);
    for (let i = 0; i < 3; i++) assert.equal(slides.getPage(i).extractText().trim(), `SLIDE ${i + 1}`);
  });

for (const notesOnly of [false, true]) it(`scales slide shapes and images in the missing-notes preview (only=${notesOnly})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Red" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="Red" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt"/><draw:frame svg:x="288pt" svg:y="72pt" svg:width="72pt" svg:height="72pt"><draw:image xlink:href="image.png"/></draw:frame></draw:page></office:presentation></office:body></office:document-content>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(0, 0, 255, 255)})
  });
  const slides = (await convert({}, undefined, input))!;
  const pdf = (await convert(notesOnly ? only : enabled, undefined, input))!;
  const slide = slides.getPage(0), preview = pdf.getPage(notesOnly ? 0 : 1);
  const source = slide.evaluateDisplayList(), target = preview.evaluateDisplayList();
  assert.equal(target.images.length, 1);
  const scale = Math.min(527.925 / slide.width, 296.957 / slide.height);
  const dx = 42.009 + (527.925 - slide.width * scale) / 2;
  const dy = 792 - 60.18 - 296.957 + (296.957 - slide.height * scale) / 2;
  const rectangle = source.paths.find(path => path.fillColor?.r === 1 && path.fillColor.g === 0)!;
  const scaled = target.paths.find(path => path.fillColor?.r === 1 && path.fillColor.g === 0)!;
  assert.ok(rectangle && scaled);
  for (const [index, point] of rectangle.segments.entries()) {
    if (!("x" in point)) continue;
    const actual = scaled.segments[index]!;
    assert.ok("x" in actual);
    assert.ok(Math.abs(actual.x - (dx + point.x * scale)) < 0.01);
    assert.ok(Math.abs(actual.y - (dy + point.y * scale)) < 0.01);
  }
  for (const [index, value] of source.images[0]!.matrix.entries())
    assert.ok(Math.abs(target.images[0]!.matrix[index]! - (value * scale + (index === 4 ? dx : index === 5 ? dy : 0))) < 0.01);
  for (const failure of ["limit", "abort"] as const) await convert(only, failure, input);
});

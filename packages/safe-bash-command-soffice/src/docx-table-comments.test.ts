import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, family = "Arial", size = 12) => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (id = 1, before = "Before ", after = " after.", anchor = "range", family = "Arial", size = 12) => `<w:p>${run(before, family, size)}${anchor === "range" ? `<w:commentRangeStart w:id="${id}"/>` : ""}${run("MARKER", family, size)}${anchor === "range" ? `<w:commentRangeEnd w:id="${id}"/>` : ""}${anchor !== "none" ? `<w:r><w:commentReference w:id="${id}"/></w:r>` : ""}${run(after, family, size)}</w:p>`;
const table = (cells: string[][]) => `<w:tbl><w:tblPr><w:tblW w:w="8640" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${cells[0]!.map(() => `<w:gridCol w:w="${8640 / cells[0]!.length}"/>`).join("")}</w:tblGrid>${cells.map(row => `<w:tr>${row.map(cell => `<w:tc>${cell}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
async function document(body: string, content = "COMMENT MARKER", author = "Review Author") {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-note-comment.docx", import.meta.url))));
  parts.set("word/comments.xml", encode(`<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${[1, 2, 3].map(id => `<w:comment w:id="${id}" w:author="${author}" w:date="2026-01-01T00:00:00Z"><w:p>${run(content)}</w:p></w:comment>`).join("")}</w:comments>`));
  parts.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}
async function convert(source: Uint8Array, route: "sync" | "command", options?: object) {
  const args = ["--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"], original = source.slice();
  if (route === "sync") {
    const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr); assert.deepEqual(files.get("/input.docx"), original);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr); assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}
async function notes(output: Uint8Array) {
  const pdf = await PDFDocument.load(output);
  return pdf.getPages().flatMap((page, index) => {
    const values = page.node.Annots();
    return Array.from({length: values?.size() ?? 0}, (_, i) => {
      assert.ok(values!.get(i) instanceof PDFRef);
      const value = values!.lookup(i, PDFDict);
      assert.equal(value.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Text");
      const string = (key: string) => value.lookup(PDFName.of(key), PDFString, PDFHexString).decodeText();
      const rect = value.lookup(PDFName.of("Rect"), PDFArray);
      return {page: index, contents: string("Contents"), author: string("T"), date: string("M"), rect: Array.from({length: 4}, (_, i) => rect.lookup(i, PDFNumber).asNumber())};
    });
  });
}
function body(output: Uint8Array) {
  const pdf = PdfDocument.load(output);
  return pdf.getPages().map(page => {
    const display = page.evaluateDisplayList({hideAnnotations: true});
    return {...display, annotations: [], glyphs: display.glyphs.map(glyph => ({...glyph, mcid: undefined})),
      operations: display.operations?.map(operation => operation.kind === "glyph" ? {...operation, value: {...operation.value, mcid: undefined}} : operation)};
  });
}
// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: moving the same paragraph into
// one fixed-width cell retains one COMMENT MARKER on page 1 for default/true,
// none for false. Author/date are preserved separately by our PDF writer.
const recorded = [
  ["Arial", 12, [180.05, 706.2, 180.1, 720]],
  ["Courier New", 24, [277.25, 692.8, 277.3, 720]],
  ["Courier New", 12, [183.6, 706.4, 183.65, 720]],
  ["Times New Roman", 18, [220.5, 699.3, 220.55, 720]]
] as const;
for (const route of ["sync", "command"] as const) for (const placement of ["table", "body"])
for (const [family, size, expected] of recorded)
it(`retains recorded ${family} ${size}pt ${placement} comments and option suppression (${route})`, async () => {
  const content = paragraph(1, "Before ", " after.", "range", family, size);
  const source = await document(placement === "table" ? table([[content]]) : content);
  const control = await convert(source, route, {ExportNotes: false});
  for (const enabled of [undefined, true, false]) {
    const output = await convert(source, route, enabled === undefined ? undefined : {ExportNotes: {type: "boolean", value: String(enabled)}});
    assert.deepEqual(body(output), body(control));
    const annotations = await notes(output);
    assert.equal(annotations.length, enabled === false ? 0 : 1, "range end and reference emit once");
    if (!annotations.length) continue;
    const {rect, ...metadata} = annotations[0]!;
    assert.deepEqual(metadata, {page: 0, contents: "COMMENT MARKER", author: "Review Author", date: "D:20260101000000Z"});
    assert.deepEqual(rect, expected, "uses the physical Writer cursor, including the one-twip width");
  }
  if (placement === "table") assert.deepEqual(body(control), body(await convert(await document(table([[paragraph(1, "Before ", " after.", "none", family, size)]])), route)));
});
for (const route of ["sync", "command"] as const)
it(`keeps point/range endpoints with their cell, paragraph and selected page (${route})`, async () => {
  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const source = await document(table([[paragraph(1, "First ", "", "none"), paragraph(2, "Cell ", "", "point")]]) + pageBreak
    + table([[`<w:p>${run("Unannotated paragraph")}</w:p>` + paragraph(1, "wrapped text ".repeat(15), "")]]));
  const output = await convert(source, route, {PageRange: "2,1"}), annotations = await notes(output), pages = body(output);
  assert.equal(pages.length, 2); assert.equal(annotations.length, 2);
  for (const annotation of annotations) {
    const glyphs = pages[annotation.page]!.glyphs, text = glyphs.map(g => g.unicode).join("");
    const last = glyphs[text.lastIndexOf("MARKER") + 5]!;
    assert.ok(Math.abs(annotation.rect[0]! - last.bbox[2]) < 1, "owns the endpoint in the correct cell");
    assert.ok(annotation.rect[1]! <= last.bbox[3] && annotation.rect[3]! >= last.bbox[1]);
  }
});
for (const mode of ["cancel", "output-limit"] as const) it(`table comments preserve atomic output on ${mode}`, async () => {
  const source = await document(table([[paragraph()]])), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel table comments");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}}, stdout: {async write() {}}, stderr: {async write() {}}}),
      error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "command"] as const)
it(`retains Unicode metadata at trimmed and empty cell endpoints (${route})`, async () => {
  const point = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
  const source = await document(table([[`<w:p>${run("  café Ω")}${point(1)}${run("   ")}${point(2)}</w:p><w:p>${point(3)}</w:p>`]]), "Review café 😀 &amp; Ω", "Zoë 李");
  const output = await convert(source, route), annotations = await notes(output);
  assert.equal(annotations.length, 3);
  for (const note of annotations) assert.deepEqual([note.contents, note.author, note.date, note.page], ["Review café 😀 & Ω", "Zoë 李", "D:20260101000000Z", 0]);
  assert.deepEqual(body(output), body(await convert(source, route, {ExportNotes: false})));
});
it("sync table comments preserve the shaping bound and existing output", async () => {
  const source = await document(table([[paragraph(1, "א".repeat(65537))]])), original = source.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.docx", source], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /working limit exceeded/);
  assert.deepEqual(files.get("/input.docx"), original); assert.strictEqual(files.get("/input.pdf"), previous);
});

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Actual PDF /Rect entries, not viewer-normalized comment icon bounds.
// Matbee 2.7.2, LibreOfficeDev 24.8.8.0.0 Emscripten; wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Identical Arial runs and page
// settings from docx-note-comment.docx, changing only w:sz to 16/24/36/48.
const recorded = [
  [8, [150, 710.8, 150.05, 720]],
  [12, [180.05, 706.2, 180.1, 720]],
  [18, [225.05, 699.3, 225.1, 720]],
  [24, [270.05, 692.4, 270.1, 720]]
] as const;

async function document(size: number, translated = false) {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-note-comment.docx", import.meta.url))));
  const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  parts.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Before ")}<w:commentRangeStart w:id="1"/>${run("MARKER")}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>${run(" after.")}</w:p><w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="${translated ? 2024 : 1440}" w:right="1800" w:bottom="1440" w:left="${translated ? 2347 : 1800}" w:header="720" w:footer="720"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

for (const route of ["sync", "async"] as const)
for (const [size, expected] of recorded)
for (const translated of [false, true])
it(`uses recorded Writer character rectangle at ${size}pt (${route}, translated=${translated})`, async () => {
  const source = await document(size, translated), original = source.slice(), files = new Map([["/input.docx", source]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!, pdf = await PDFDocument.load(output);
  const annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(pdf.getPageCount(), 1); assert.equal(annotations.size(), 1);
  const annotation = annotations.lookup(0, PDFDict), rect = annotation.lookup(PDFName.of("Rect"), PDFArray);
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(rect.lookup(i, PDFNumber).asNumber() - (expected[i]! + (translated ? i % 2 ? -29.2 : 27.35 : 0))) < 0.00001, `coordinate ${i}: ${rect}`);
  for (const [key, value] of [["Contents", "COMMENT MARKER"], ["T", "Review Author"], ["M", "D:20260101000000Z"]])
    assert.equal(annotation.lookup(PDFName.of(key!), PDFString, PDFHexString).decodeText(), value);
  const controlArgs = ["--convert-to", 'pdf:writer_pdf_Export:{"ExportNotes":false}', "/input.docx"];
  const control = route === "sync" ? runSofficeCliSync(controlArgs, files) : await runSofficeCli(controlArgs, files);
  assert.equal(control.exitCode, 0, control.stderr);
  const painting = (bytes: Uint8Array) => ({...PdfDocument.load(bytes).getPage(0).evaluateDisplayList({hideAnnotations: true}), annotations: []});
  assert.deepEqual(painting(output), painting(files.get("/input.pdf")!), "annotation geometry does not change body glyphs or painting");
  assert.deepEqual(files.get("/input.docx"), original);
});

it("command uses the same recorded rectangle and cleans up retained storage", async () => {
  const source = await document(12), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = await PDFDocument.load(await readFuseFile(fs, "/input.pdf"));
    const notes = pdf.getPage(0).node.Annots()!;
    assert.equal(notes.size(), 1);
    assert.deepEqual(notes.lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray).asArray().map(n => (n as PDFNumber).asNumber()), recorded[1][1]);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const mode of ["cancel", "output-limit"] as const) it(`comment rectangle export preserves prior output on ${mode}`, async () => {
  const source = await document(24), previous = encode("prior output"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel comment export");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

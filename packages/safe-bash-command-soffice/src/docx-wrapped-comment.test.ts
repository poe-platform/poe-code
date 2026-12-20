import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function document(anchor: number, spacing = "", mixed = false) {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-note-comment.docx", import.meta.url))));
  const run = (text: string, size = 24) => `<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const phrase = (index: number) => `${run("Before ")}${index === anchor ? '<w:commentRangeStart w:id="1"/>' : ""}${run("MARKER")}${index === anchor ? '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>' : ""}${run(" after.", mixed && index === 2 ? 12 : 24)}`;
  parts.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr>${spacing}</w:pPr>${phrase(1)}${phrase(2)}</w:p><w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten
// /Rect entries and body baselines; wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// The three second-line pages paint identically at 144, 288 and 576 DPI.
const recorded = [
  {anchor: 1, spacing: "", rect: [277.25, 692.8, 277.3, 720], baselines: [700, 668.75, 627.5]},
  {anchor: 2, spacing: "", rect: [176.4, 661.55, 176.45, 692.8], baselines: [700, 668.75, 627.5]},
  {anchor: 2, spacing: '<w:spacing w:line="240" w:lineRule="auto"/>', rect: [176.4, 665.6, 176.45, 692.8], baselines: [700, 672.8, 635.6]},
  {anchor: 2, spacing: '<w:spacing w:line="360" w:lineRule="auto"/>', rect: [176.4, 652, 176.45, 692.8], baselines: [700, 659.2, 608.4]}
];

for (const route of ["sync", "command"] as const)
for (const {anchor, spacing, rect, baselines} of recorded)
it(`uses the recorded wrapped comment cursor (${route}, anchor=${anchor}, ${spacing || "default"})`, async () => {
  const source = await document(anchor, spacing), original = source.slice(), files = new Map([["/input.docx", source]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync") {
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/input.pdf")!;
    assert.deepEqual(files.get("/input.docx"), original);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", source);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      output = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  }
  const pdf = await PDFDocument.load(output), annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(pdf.getPageCount(), 1); assert.equal(annotations.size(), 1);
  const actual = annotations.lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray).asArray().map(n => (n as PDFNumber).asNumber());
  assert.deepEqual(actual, rect);
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList({hideAnnotations: true}).glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before MARKER after.Before MARKER after.Second body paragraph.");
  assert.deepEqual([...new Set(glyphs.map(g => Math.round(g.baselineY * 100) / 100))], baselines);
  assert.ok(glyphs.every(g => g.fontSize === 24));
});

// Neighboring controls derived from Writer's proportional line-box rule:
// leading belongs to the whole line, not the font at the comment endpoint.
for (const route of ["sync", "async"] as const)
for (const [anchor, mixed, line, expected] of [
  [1, false, 360, [277.25, 692.8, 277.3, 720]],
  [2, true, 360, [176.4, 652, 176.45, 692.8]],
  [2, true, 240, [176.4, 665.6, 176.45, 692.8]],
  [2, false, 480, [176.4, 638.4, 176.45, 692.8]]
] as const)
it(`preserves neighboring comment line boxes (${route}, anchor=${anchor}, mixed=${mixed}, line=${line})`, async () => {
  const source = await document(anchor, `<w:spacing w:line="${line}" w:lineRule="auto"/>`, mixed);
  const files = new Map([["/input.docx", source]]), args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!, pdf = await PDFDocument.load(output);
  const rect = pdf.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray);
  assert.deepEqual(rect.asArray().map(n => (n as PDFNumber).asNumber()), expected);
  const controlArgs = ["--convert-to", 'pdf:writer_pdf_Export:{"ExportNotes":false}', "/input.docx"];
  const control = route === "sync" ? runSofficeCliSync(controlArgs, files) : await runSofficeCli(controlArgs, files);
  assert.equal(control.exitCode, 0, control.stderr);
  const painting = (bytes: Uint8Array) => ({...PdfDocument.load(bytes).getPage(0).evaluateDisplayList({hideAnnotations: true}), annotations: []});
  assert.deepEqual(painting(output), painting(files.get("/input.pdf")!));
});

for (const mode of ["cancel", "output-limit"] as const)
it(`keeps wrapped comment output atomic on ${mode}`, async () => {
  const source = await document(2, '<w:spacing w:line="360" w:lineRule="auto"/>'), previous = encode("prior output"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel wrapped comment export");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument, PDFName} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-header-controls/reference.json" with {type: "json"};

const sources = new Map(await Promise.all(reference.cases.map(async expected => {
  const bytes = new Uint8Array(await readFile(new URL(`./fixtures/docx-header-controls/${expected.file}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expected.sha256);
  return [expected.file, bytes] as const;
})));

async function convert(source: Uint8Array, route: string, failure?: string) {
  const original = source.slice(), previous = new TextEncoder().encode("existing output");
  const files = new Map([["/input.docx", source], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const error = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, failure ? 1 : 0, error);
    assert.deepEqual(source, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) {
      assert.ok(error.includes(failure), error);
      assert.deepEqual(output, previous, "failed conversion preserves the previous output");
      return;
    }
    const pdf = await PDFDocument.load(output);
    assert.equal(pdf.getPageCount(), 1);
    assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, 0, "header controls are ordinary text, never widgets");
    assert.equal(pdf.catalog.has(PDFName.of("AcroForm")), false);
    return PdfDocument.load(output).getPage(0);
  } finally {await fs.destroy();}
}

// Compare the two implementations once, then smoke-test the other public routes.
for (const route of ["command", "sync"]) for (const expected of reference.cases)
it(`renders recorded ${expected.file} without widgets (${route})`, async () => {
  const page = (await convert(sources.get(expected.file)!, route))!;
  assert.deepEqual([page.width, page.height], expected.pages[0]!.size);
  const glyphs = [...page.evaluateDisplayList().glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.pages[0]!.text.split("\n").join(""));
});

for (const route of ["file", "bytes"]) it(`renders the header text control through ${route}`, async () => {
  const page = (await convert(sources.get("header-control")!, route))!;
  assert.equal(page.evaluateDisplayList().glyphs.filter(g => g.baselineY > 720).map(g => g.unicode).join(""), "Before Alex After");
});

function header(content: string) {
  const entries = readZipArchiveEntries(sources.get("header-control")!);
  entries.set("word/header1.xml", new TextEncoder().encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${content}</w:hdr>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

const properties = '<w:sdtPr><w:alias w:val="METADATA"/><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:placeholder><w:docPart w:val="METADATA"/></w:placeholder><w:text/></w:sdtPr>';
const run = '<w:r><w:rPr><w:b/><w:i/><w:sz w:val="28"/></w:rPr><w:t>Alex</w:t></w:r>';
for (const route of ["command", "sync"]) it(`preserves child styling and paragraph order without rendering control metadata (${route})`, async () => {
  const page = (await convert(header(`<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:sdt>${properties}<w:sdtEndPr><w:rPr><w:b/></w:rPr></w:sdtEndPr><w:sdtContent>${run}</w:sdtContent></w:sdt><w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p><w:p><w:r><w:t>Second header</w:t></w:r></w:p>`), route))!;
  const glyphs = page.evaluateDisplayList().glyphs.filter(g => g.baselineY > 720);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before Alex AfterSecond header");
  assert.ok(glyphs.slice(7, 11).every(g => g.fontSize === 14 && g.fontName.includes("BoldItalic")));
  assert.ok(glyphs.slice(11).every(g => g.fontSize === 12 && !g.fontName.includes("Bold")));
  assert.ok(glyphs[17]!.baselineY < glyphs[0]!.baselineY);
});

for (const route of ["command", "sync"]) it(`handles empty and adjacent header controls (${route})`, async () => {
  const page = (await convert(header(`<w:p><w:sdt>${properties}<w:sdtContent/></w:sdt><w:sdt>${properties}<w:sdtContent>${run}</w:sdtContent></w:sdt><w:sdt><w:sdtContent>${run}</w:sdtContent>${properties}</w:sdt></w:p>`), route))!;
  assert.equal(page.evaluateDisplayList().glyphs.filter(g => g.baselineY > 720).map(g => g.unicode).join(""), "AlexAlex");
});

for (const route of ["command", "sync"]) for (const [content, error] of [
  ['<w:p><w:unknown><w:r><w:t>Hidden</w:t></w:r></w:unknown></w:p>', "content: unknown"],
  [`<w:p><w:sdt>${properties}<w:sdtContent><w:unknown/></w:sdtContent></w:sdt></w:p>`, "content: unknown"],
  ['<w:p><w:sdtContent><w:r><w:t>Orphan</w:t></w:r></w:sdtContent></w:p>', "content: sdtContent"],
  ['<w:p><w:sdt><w:sdtPr><w:date/></w:sdtPr><w:sdtContent><w:r><w:t>Date</w:t></w:r></w:sdtContent></w:sdt></w:p>', "content: sdt"],
  [`<w:p><w:sdt>${properties}<w:sdtContent>${run}</w:sdtContent><w:unknown/></w:sdt></w:p>`, "content: sdt"],
  [`<w:p><w:sdt>${properties}<w:sdtContent><w:sdt>${properties}<w:sdtContent>${run}</w:sdtContent></w:sdt></w:sdtContent></w:sdt></w:p>`, "content: sdt"],
  [`<w:p><w:sdt>${properties}</w:sdt></w:p>`, "content: sdt"]
] as const) it(`rejects unsupported header markup atomically (${route}, ${error}, ${content.length})`, async () => {
  await convert(header(content), route, error);
});

for (const mode of ["cancel", "output-limit"]) it(`cleans header control conversion storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel header control conversion");
  const source = sources.get("header-control")!, previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort(failure);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

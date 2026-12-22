import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-bookmarks/reference.json" with {type: "json"};

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-bookmarks/${name}.docx`, import.meta.url)));
function edit(source: Uint8Array, transform: (xml: string) => string) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(transform(new TextDecoder().decode(entries.get("word/document.xml")))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(source: Uint8Array, route = "command") {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"];
  if (route === "bytes") {
    const files = new Map([["/source.docx", source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), source);
    assert.deepEqual([...files.keys()].sort(), ["/output/source.pdf", "/source.docx"]);
    return files.get("/output/source.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", source);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["output", "source.docx"]);
    return await readFuseFile(fs, "/output/source.pdf");
  } finally {await fs.destroy();}
}
async function checkDestination(output: Uint8Array, expected: number[]) {
  const pdf = await PDFDocument.load(output);
  assert.equal(pdf.getPageCount(), 2);
  assert.equal(pdf.getPage(0).node.Annots()?.size() ?? 0, 0);
  const annotations = pdf.getPage(1).node.Annots();
  assert.equal(annotations?.size(), 1);
  const link = annotations!.lookup(0, PDFDict);
  assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
  const action = link.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
  const destination = action.lookup(PDFName.of("D"), PDFArray);
  assert.equal(destination.get(0).toString(), pdf.getPage(0).ref.toString());
  assert.equal(destination.get(1).toString(), "/XYZ");
  assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - expected[0]!) < 0.01);
  assert.ok(Math.abs(pdf.getPage(0).getHeight() - destination.lookup(3, PDFNumber).asNumber() - expected[1]!) < 0.01);
}

// Recorded reference destinations only: Heading1 styling and annotation rectangles
// have separate fidelity differences. Compare body paint against an unresolved link.
for (const expected of reference.cases) it(`resolves the recorded ${expected.id} DOCX bookmark`, async () => {
  const source = fixture(expected.id), output = await convert(source);
  await checkDestination(output, expected.destination);
  const display = PdfDocument.load(output);
  const control = PdfDocument.load(await convert(edit(source, xml => xml.replace('w:anchor="ChapterOne"', 'w:anchor="missing"'))));
  assert.equal(display.getPageCount(), expected.pages.length);
  for (const [page, recorded] of expected.pages.entries()) {
    const body = display.getPage(page).evaluateDisplayList({hideAnnotations: true});
    assert.equal(body.glyphs.map(glyph => glyph.unicode).join(""), recorded.text.split("\n").join(""));
    assert.deepEqual({...body, annotations: []}, {...control.getPage(page).evaluateDisplayList({hideAnnotations: true}), annotations: []});
  }
});
for (const route of ["file", "bytes"]) it(`preserves DOCX PDF navigation through the ${route} API`, async () => {
  await checkDestination(await convert(fixture("plain-prefix"), route), [115.2, 72]);
});
it("keeps a range start as the destination when its end is on another page", async () => {
  const source = edit(fixture("plain-range"), xml => xml.replace('<w:bookmarkEnd w:id="1" />', "").replace('<w:bookmarkEnd w:id="2" />', '<w:bookmarkEnd w:id="2" /><w:bookmarkEnd w:id="1" />'));
  await checkDestination(await convert(source), [72, 72]);
});
for (const mode of ["cancel", "output-limit"] as const) it(`keeps DOCX bookmark output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel bookmark PDF");
  const source = fixture("plain-range"), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/source.docx", source);
    await writeFuseFile(fs, "/source.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});

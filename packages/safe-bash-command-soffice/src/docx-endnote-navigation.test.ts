import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-endnote-navigation/reference.json" with {type: "json"};

const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-endnote-navigation/plain.docx", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
async function convert(source: Uint8Array, route: "command" | "alias" | "async" | "file" = "command", range?: string) {
  const backing = createMemoryFuseFileSystem(), original = source.slice(), files = new Map([["/input.docx", source]]);
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", source);
    const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({PageRange: range})}`, "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (route === "alias" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    if (route !== "async") assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return route === "async" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf");
  } finally {await backing.destroy();}
}

// The oracle establishes the two directions; geometry follows our rendered text,
// since body and note font/layout fidelity is covered separately.
async function verify(bytes: Uint8Array, pairs: {label: string; body: number; note: number}[]) {
  const pdf = await PDFDocument.load(bytes), display = PdfDocument.load(bytes);
  const links = pdf.getPages().flatMap((page, pageIndex) => {
    const glyphs = display.getPage(pageIndex).evaluateDisplayList().glyphs, annotations = page.node.Annots();
    return Array.from({length: annotations?.size() ?? 0}, (_, index) => {
      const annotation = annotations!.lookup(index, PDFDict), action = annotation.lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.get(PDFName.of("S")), PDFName.of("GoTo"));
      assert.equal(action.has(PDFName.of("URI")), false);
      const destination = action.lookup(PDFName.of("D"), PDFArray);
      assert.equal(destination.get(1), PDFName.of("XYZ"));
      const rect = annotation.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
      const selected = glyphs.filter(glyph => {
        const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY;
        return x >= rect[0]! && x < rect[2]! && y >= rect[1]! && y < rect[3]!;
      }).map(glyph => glyph.unicode).join("");
      return {page: pageIndex, rect, selected, target: pdf.getPages().findIndex(candidate => candidate.ref === destination.get(0)),
        x: destination.lookup(2, PDFNumber).asNumber(), y: destination.lookup(3, PDFNumber).asNumber()};
    });
  });
  assert.equal(links.length, pairs.length * 2, "one forward link and one backlink per endnote");
  for (const {label, body: bodyPage, note: notePage} of pairs) {
    const pair = links.filter(link => link.selected === label);
    assert.equal(pair.length, 2, `only marker ${label} is clickable`);
    const body = pair.find(link => link.page === bodyPage && link.target === notePage && (bodyPage !== notePage || link.y < link.rect[3]!))!;
    assert.ok(body, `body marker ${label} targets its note page`);
    const note = pair.find(link => link !== body)!;
    assert.equal(note.page, notePage); assert.equal(note.target, bodyPage);
    assert.ok(Math.abs(body.x - note.rect[2]!) < 0.2, "forward target starts at note text after its marker");
    assert.ok(Math.abs(body.y - note.rect[3]!) < 0.2);
    assert.ok(Math.abs(note.x - body.rect[0]!) < 0.2, "backlink returns to its own body marker");
    assert.ok(Math.abs(note.y - body.rect[3]!) < 0.2);
  }
}
for (const route of ["command", "alias", "async", "file"] as const) it(`retains automatic endnote navigation through ${route}`, async () => {
  const bytes = await convert(input, route);
  assert.equal(PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), reference.record.text.replaceAll("\n", ""));
  await verify(bytes, [{label: "1", body: 0, note: 0}]);
});
for (const suffix of ["tab", "tab-rtl"]) it(`retains generated endnote markers and navigation with ${suffix}`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-endnote-origin/note-origin-isolated-endnote-arial-${suffix}.docx`, import.meta.url)));
  await verify(await convert(source), [{label: "i", body: 0, note: 0}]);
});
it("keeps multiple endnote identities separate across pages and page selection", async () => {
  const parts = readZipArchiveEntries(input);
  const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const ref = (id: number) => `<w:r><w:endnoteReference w:id="${id}"/></w:r>`;
  const body = `<w:p>${run("First ")}${ref(8)}${run(" middle ")}${ref(3)}${run(" after")}</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Second ")}${ref(12)}${run(" after")}</w:p>`;
  const document = decode(parts.get("word/document.xml"));
  parts.set("word/document.xml", encode(document.slice(0, document.indexOf("<w:body>") + 8) + body + document.slice(document.indexOf("<w:sectPr"))));
  parts.set("word/endnotes.xml", encode(`<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${[3, 12, 8].map(id => `<w:endnote w:id="${id}"><w:p>${id === 12 ? "<w:pPr><w:pageBreakBefore/></w:pPr>" : ""}<w:r><w:endnoteRef/></w:r>${run(" Note text")}</w:p></w:endnote>`).join("")}</w:endnotes>`));
  const source = createStoredZipArchive(Object.fromEntries(parts));
  await verify(await convert(source), [{label: "1", body: 0, note: 1}, {label: "2", body: 0, note: 1}, {label: "3", body: 1, note: 2}]);
  await verify(await convert(source, "command", "3,2,1"), [{label: "1", body: 2, note: 1}, {label: "2", body: 2, note: 1}, {label: "3", body: 1, note: 0}]);
});
for (const mode of ["output limit", "cancellation"] as const) it(`keeps endnote output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous PDF"), stopped = new Error("cancel endnote PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancellation") setTimeout(() => controller.abort(stopped), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancellation" ? error === stopped : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

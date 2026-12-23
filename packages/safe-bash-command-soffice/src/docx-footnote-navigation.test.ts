import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

// Reduced input from the recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8
// control: two GoTo links, body marker -> note text and note marker -> body.
// Geometry is checked against the rendered markers, not oracle pixel positions.
const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-footnote-navigation/plain.docx", import.meta.url)));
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

async function verify(bytes: Uint8Array, labels: string[][]) {
  const pdf = await PDFDocument.load(bytes), display = PdfDocument.load(bytes);
  assert.equal(pdf.getPageCount(), labels.length);
  for (const [pageIndex, markers] of labels.entries()) {
    const page = pdf.getPage(pageIndex), glyphs = display.getPage(pageIndex).evaluateDisplayList().glyphs;
    const annotations = page.node.Annots();
    assert.equal(annotations?.size() ?? 0, markers.length * 2, "one forward link and one backlink per note");
    const links = Array.from({length: annotations!.size()}, (_, index) => {
      const annotation = annotations!.lookup(index, PDFDict), action = annotation.lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.get(PDFName.of("S")), PDFName.of("GoTo"));
      assert.equal(action.has(PDFName.of("URI")), false);
      const destination = action.lookup(PDFName.of("D"), PDFArray);
      assert.equal(destination.get(0), page.ref, "target is on the marker's output page");
      const rect = annotation.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
      const selected = glyphs.filter(glyph => {
        const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY;
        return x >= rect[0]! && x < rect[2]! && y >= rect[1]! && y < rect[3]!;
      }).map(glyph => glyph.unicode).join("");
      return {rect, selected, x: destination.lookup(2, PDFNumber).asNumber(), y: destination.lookup(3, PDFNumber).asNumber()};
    });
    for (const marker of markers) {
      const pair = links.filter(link => link.selected === marker).sort((a, b) => b.rect[3]! - a.rect[3]!);
      assert.equal(pair.length, 2, `only marker ${marker} is clickable`);
      const [body, note] = pair;
      assert.ok(Math.abs(body!.x - note!.rect[2]!) < 0.2, "forward target starts at note text after its marker");
      assert.ok(Math.abs(body!.y - note!.rect[3]!) < 0.2);
      assert.ok(Math.abs(note!.x - body!.rect[0]!) < 0.2, "backlink returns to its own body marker");
      assert.ok(Math.abs(note!.y - body!.rect[3]!) < 0.2);
    }
  }
}

for (const route of ["command", "alias", "async", "file"] as const) it(`retains automatic footnote navigation through ${route}`, async () => {
  const bytes = await convert(input, route);
  assert.equal(PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body after1 Note before Plain control Note after");
  await verify(bytes, [["1"]]);
});

it("keeps multiple footnote identities separate across pages and page selection", async () => {
  const parts = readZipArchiveEntries(input);
  const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const reference = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
  const body = `<w:p>${run("First ")}${reference(8)}${run(" middle ")}${reference(3)}${run(" after")}</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Second ")}${reference(12)}${run(" after")}</w:p>`;
  const document = decode(parts.get("word/document.xml"));
  parts.set("word/document.xml", encode(document.slice(0, document.indexOf("<w:body>") + 8) + body + document.slice(document.indexOf("<w:sectPr"))));
  parts.set("word/footnotes.xml", encode(`<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${[3, 12, 8].map(id => `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>${run(" Note text")}</w:p></w:footnote>`).join("")}</w:footnotes>`));
  const source = createStoredZipArchive(Object.fromEntries(parts));
  await verify(await convert(source), [["1", "2"], ["3"]]);
  await verify(await convert(source, "command", "2,1"), [["3"], ["1", "2"]]);
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('<w:numFmt w:val="decimal"/>', '<w:numFmt w:val="decimal"/><w:numRestart w:val="eachPage"/>')));
  await verify(await convert(createStoredZipArchive(Object.fromEntries(parts))), [["1", "2"], ["1"]]);
});

it("connects shaped body and footnote markers without linking surrounding text", async () => {
  const parts = readZipArchiveEntries(input);
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace("Body before", "Body שָׁלוֹם before")));
  parts.set("word/footnotes.xml", encode(decode(parts.get("word/footnotes.xml")).replace("Plain control", "Plain שָׁלוֹם control")));
  await verify(await convert(createStoredZipArchive(Object.fromEntries(parts))), [["1"]]);
});

for (const mode of ["output limit", "cancellation"] as const) it(`preserves source, prior output and storage cleanup on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), handles = new Set<unknown>();
  const previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancellation") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), mode === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal(handles.size, 0);
  } finally {await backing.destroy();}
});

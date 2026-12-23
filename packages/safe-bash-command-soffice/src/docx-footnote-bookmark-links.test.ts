import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

// Reuse the compact external-link package with the recorded internal note XML.
const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-footnote-links/external.docx", import.meta.url))));
parts.set("word/footnotes.xml", readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-note-internal-links/footnote.docx", import.meta.url)))).get("word/footnotes.xml")!);
const input = createStoredZipArchive(Object.fromEntries(parts));
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function convert(source: Uint8Array, route: "command" | "async" | "file" = "command") {
  const backing = createMemoryFuseFileSystem(), original = source.slice(), files = new Map([["/input.docx", source]]);
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", source);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(backing, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.docx", "/input.pdf"]);
    return route === "async" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf");
  } finally {await backing.destroy();}
}

async function links(output: Uint8Array, pageIndex = 0, targetPage = 0, target = [90, 85.8]) {
  const pdf = await PDFDocument.load(output), page = pdf.getPage(pageIndex);
  const annotations = page.node.Annots();
  assert.ok(annotations && annotations.size(), "footnote label has a PDF link annotation");
  const display = PdfDocument.load(output).getPage(pageIndex).evaluateDisplayList();
  return Array.from({length: annotations.size()}, (_, index) => {
    const link = annotations.lookup(index, PDFDict);
    assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
    const bounds = link.lookup(PDFName.of("Rect"), PDFArray);
    const rect = Array.from({length: 4}, (_, i) => bounds.lookup(i, PDFNumber).asNumber());
    const label = display.glyphs.filter(glyph => {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY;
      return x >= rect[0]! && x < rect[2]! && y >= rect[1]! && y < rect[3]!;
    }).map(glyph => glyph.unicode).join("");
    // Automatic citation links are independent of authored bookmark links.
    if (label === "1") return undefined;
    const action = link.lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
    const destination = action.lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(targetPage).ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - target[0]!) < 0.01);
    assert.ok(Math.abs(pdf.getPage(targetPage).getHeight() - destination.lookup(3, PDFNumber).asNumber() - target[1]!) < 0.01);
    return label;
  }).filter((label): label is string => label !== undefined);
}

// LibreOffice WASM 24.8.8.0.0 records a GoTo over "Jump to target" to
// page 0, x90/y85.8pt. Footnote paint geometry has separate fidelity differences.
for (const route of ["command", "async", "file"] as const) it(`resolves the footnote bookmark label through ${route}`, async () => {
  const output = await convert(input, route);
  assert.deepEqual(await links(output), ["Jump to target"]);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body afterDestination text1 Note before Jump to target Note after");
});

it("keeps wrapped, styled footnote links separate and resolves a later-page bookmark", async () => {
  const parts = readZipArchiveEntries(input), label = "Jump to target ".repeat(12).trim();
  const note = decode(parts.get("word/footnotes.xml"));
  const start = note.indexOf('<w:hyperlink w:anchor="Destination">'), end = note.indexOf("</w:hyperlink>", start) + "</w:hyperlink>".length;
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  parts.set("word/footnotes.xml", encode(note.slice(0, start) + `<w:hyperlink w:anchor="Destination">${run("Jump ", '<w:b/><w:color w:val="123456"/><w:u w:val="none"/>')}${run(label.slice(5), '<w:i/><w:u w:val="double"/>')}</w:hyperlink>${run(" GAP ")}<w:hyperlink w:anchor="Destination">${run("Second")}</w:hyperlink>` + note.slice(end)));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('<w:bookmarkStart', '<w:r><w:br w:type="page"/></w:r><w:bookmarkStart')));
  const output = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  const labels = await links(output, 0, 1, [90, 72]);
  assert.ok(labels.length >= 3);
  assert.equal(labels.slice(0, -1).map(label => label.trim()).join(" "), label);
  assert.equal(labels.at(-1), "Second");
  const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  const glyph = display.glyphs.find(glyph => glyph.unicode === "J" && glyph.baselineY < 200)!;
  assert.deepEqual(glyph.color, {r: 0x12 / 255, g: 0x34 / 255, b: 0x56 / 255});
});

it("streams an escaped UTF-8 bookmark target and leaves an unresolved target unlinked", async () => {
  const parts = readZipArchiveEntries(input), target = "目é".repeat(4000) + '&quot;&amp;&lt;&gt;';
  for (const path of ["word/document.xml", "word/footnotes.xml"])
    parts.set(path, encode(decode(parts.get(path)).replace('="Destination"', `="${target}"`)));
  assert.deepEqual(await links(await convert(createStoredZipArchive(Object.fromEntries(parts)))), ["Jump to target"]);
  parts.set("word/footnotes.xml", encode(decode(parts.get("word/footnotes.xml")).replace(`="${target}"`, '="missing"')));
  const display = PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts)))).getPage(0).evaluateDisplayList();
  const label = display.glyphs.find(glyph => glyph.unicode === "J" && glyph.baselineY < 200)!;
  assert.ok(display.annotations.every(link => label.matrix[4] < link.rect[0] || label.matrix[4] >= link.rect[2] || label.baselineY < link.rect[1] || label.baselineY >= link.rect[3]));
});

for (const mode of ["output limit", "cancellation"] as const) it(`keeps bookmark output atomic on ${mode}`, async () => {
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
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

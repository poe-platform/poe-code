import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 results: absent/empty remain empty;
// the Unicode title is exact in PDF Info and in PDF/A-2's XMP.
const title = "Quarterly résumé — α & β";
const inputs = new Map(["absent", "empty", "unicode"].map(variant => [variant,
  new Uint8Array(readFileSync(new URL(`./fixtures/pptx-pdf-title/${variant}.pptx`, import.meta.url)))]));
const archival = 'pdf:impress_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"2"}}';
const encode = (text: string) => new TextEncoder().encode(text);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

async function convert(input: Uint8Array, format: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/unrelated-filename.pptx", input);
    const args = ["--headless", "--convert-to", format, "/unrelated-filename.pptx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/unrelated-filename.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["unrelated-filename.pdf", "unrelated-filename.pptx"]);
    return await readFuseFile(fs, "/unrelated-filename.pdf");
  } finally {await fs.destroy();}
}

async function checkTitle(bytes: Uint8Array, expected: string, format: string) {
  assert.equal(PdfDocument.load(bytes).getMetadata().title ?? "", expected);
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getTitle() ?? "", expected);
  if (format === "pdf") return;
  const metadata = pdf.catalog.lookup(PDFName.of("Metadata"));
  assert.ok(metadata instanceof PDFRawStream);
  const xmp = new TextDecoder().decode(decodePDFRawStream(metadata).decode());
  assert.ok(xmp.includes("<pdfaid:part>2</pdfaid:part>"));
  if (expected) assert.ok(xmp.includes(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escape(expected)}</rdf:li></rdf:Alt></dc:title>`));
  else assert.ok(!xmp.includes("<dc:title>") || xmp.includes('<rdf:li xml:lang="x-default"></rdf:li>'));
}

for (const format of ["pdf", archival]) for (const route of ["command", "file"] as const)
it(`retains authored PPTX titles without altering slides (${format}, ${route})`, async () => {
  let baseline: PdfDocument | undefined;
  for (const [variant, input] of inputs) {
    const bytes = await convert(input, format, route), pdf = PdfDocument.load(bytes);
    await checkTitle(bytes, variant === "unicode" ? title : "", format);
    baseline ??= pdf;
    assert.equal(pdf.extractText().trim(), "First plain paragraph\nSecond plain paragraph");
    assert.deepEqual({...pdf.getMetadata(), title: undefined}, {...baseline.getMetadata(), title: undefined});
    assert.deepEqual(pdf.getPages().map(page => page.getMediaBox()), baseline.getPages().map(page => page.getMediaBox()));
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList(), baseline.getPage(0).evaluateDisplayList());
  }
});

for (const format of ["pdf", archival]) it(`resolves relocated core properties and streams a long namespaced title (${format})`, async t => {
  const entries = readZipArchiveEntries(inputs.get("unicode")!);
  const path = "metadata/authored-properties.xml", expected = " résumé & <東京> 😀 &amp; " + "é".repeat(8200);
  const serialize = (node: XmlElement): string => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value === "docProps/core.xml" ? "./" + path : a.value === "/docProps/core.xml" ? "/" + path : a.value)}"`).join("")}>${node.content.map(child => child.kind === "element" ? serialize(child) : escape(child.text)).join("")}</${node.name}>`;
  for (const name of ["_rels/.rels", "[Content_Types].xml"])
    entries.set(name, encode(serialize(parseXml(new TextDecoder().decode(entries.get(name)!)))));
  entries.set(path, encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:d="http://purl.org/dc/elements/1.1/"><cp:title>Wrong namespace</cp:title><d:subject>Wrong field</d:subject><d:title> résumé &amp; &lt;東京&gt; &#x1F600; &amp;amp; ${"é".repeat(8200)}</d:title></cp:coreProperties>`));
  // Leave an unreferenced core.xml with a different title to detect filename guessing.
  let largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  await checkTitle(await convert(createStoredZipArchive(Object.fromEntries(entries)), format, "command"), expected, format);
  assert.ok(largestRead <= 16384, `largest read: ${largestRead}`);
  assert.ok(largestWrite <= 16384, `largest write: ${largestWrite}`);
});

for (const failure of ["storage", "cancellation", "output limit"] as const)
it(`preserves PPTX source and previous PDF on title export ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const input = inputs.get("unicode")!;
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let injected = false, stderr = "";
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      if (new TextDecoder().decode(bytes).includes("<pdfaid:part>2</pdfaid:part>")) {
        injected = true;
        if (failure === "storage") throw new Error("title metadata storage failed");
        if (failure === "cancellation") controller.abort();
      }
      await write.call(this, position, bytes);
    });
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", archival, "/input.pptx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "storage") {assert.equal((await run()).exitCode, 1); assert.ok(stderr.includes("title metadata storage failed"));}
    else await assert.rejects(run, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally {await fs.destroy();}
});

for (const relationship of ["absent", "external", "unrelated"] as const)
it(`does not infer a title from unreferenced core properties (${relationship})`, async () => {
  const entries = readZipArchiveEntries(inputs.get("unicode")!);
  if (relationship === "absent") entries.delete("_rels/.rels");
  else entries.set("_rels/.rels", encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/${relationship === "unrelated" ? "thumbnail" : "core-properties"}" Target="docProps/core.xml"${relationship === "external" ? ' TargetMode="External"' : ''}/></Relationships>`));
  await checkTitle(await convert(createStoredZipArchive(Object.fromEntries(entries)), "pdf", "command"), "", "pdf");
});

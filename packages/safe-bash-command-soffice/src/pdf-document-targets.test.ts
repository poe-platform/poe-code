import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString, decodePDFRawStream } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const reference = JSON.parse(await readFile(new URL("./fixtures/word-pdf-targets/reference.json", import.meta.url), "utf8")) as {
  cases: {format: string; option: string; inputSHA256: string; uris: string[]}[];
};

async function convert(source: Uint8Array, extension: string, option: unknown, route = "command") {
  const path = `/input.${extension}`, output = "/output/input.pdf";
  const args = ["--headless", "--convert-to", option === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ConvertOOoTargetToPDFTarget: option})}`, "--outdir", "/output", path];
  if (route === "bytes" || route === "sync") {
    const files = new Map([[path, source.slice()]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get(path), source);
    assert.deepEqual([...files.keys()].sort(), [path, output]);
    return files.get(output)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, path, source);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, path), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, "output"]);
    return await readFuseFile(fs, output);
  } finally {await fs.destroy();}
}

function links(pdf: PDFDocument) {
  return pdf.getPages().flatMap(page => {
    const annotations = page.node.Annots();
    return Array.from({length: annotations?.size() ?? 0}, (_, index) => annotations!.lookup(index, PDFDict))
      .sort((a, b) => b.lookup(PDFName.of("Rect"), PDFArray).lookup(1, PDFNumber).asNumber() - a.lookup(PDFName.of("Rect"), PDFArray).lookup(1, PDFNumber).asNumber())
      .map(annotation => {
        const action = annotation.lookupMaybe(PDFName.of("A"), PDFDict);
        return {rect: annotation.lookup(PDFName.of("Rect"))!.toString(), action: (action ?? annotation.lookup(PDFName.of("Dest"), PDFArray)).toString(),
          uri: action?.lookupMaybe(PDFName.of("URI"), PDFString, PDFHexString)?.decodeText()};
      });
  });
}

for (const [extension, route] of [["docx", "command"], ["odt", "command"], ["docx", "sync"]] as const) it(`matches recorded ${extension} document-target options without changing page content or internal links (${route})`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/word-pdf-targets/source.${extension}`, import.meta.url)));
  const baseline = await PDFDocument.load(await convert(source, extension, undefined, route), {updateMetadata: false});
  for (const recorded of reference.cases.filter(row => row.format === extension)) {
    assert.equal(createHash("sha256").update(source).digest("hex"), recorded.inputSHA256);
    const option = recorded.option === "default" ? undefined : {type: "boolean", value: recorded.option === "convert-true" ? "true" : "false"};
    const pdf = recorded.option === "default" ? baseline : await PDFDocument.load(await convert(source, extension, option, route), {updateMetadata: false});
    assert.equal(pdf.getPageCount(), baseline.getPageCount());
    assert.deepEqual(links(pdf).filter(link => link.uri !== undefined).map(link => link.uri), recorded.uris);
    assert.deepEqual(links(pdf).map(link => link.rect), links(baseline).map(link => link.rect));
    assert.deepEqual(links(pdf).filter(link => !link.uri), links(baseline).filter(link => !link.uri));
    assert.equal(pdf.catalog.get(PDFName.of("Names"))?.toString(), baseline.catalog.get(PDFName.of("Names"))?.toString());
    assert.equal(pdf.catalog.get(PDFName.of("Dests"))?.toString(), baseline.catalog.get(PDFName.of("Dests"))?.toString());
    assert.equal(pdf.context.lookup(pdf.context.trailerInfo.Info)?.toString(), baseline.context.lookup(baseline.context.trailerInfo.Info)?.toString());
    const streams = (document: PDFDocument) => document.context.enumerateIndirectObjects()
      .flatMap(([, object]) => object instanceof PDFRawStream ? [decodePDFRawStream(object).decode()] : []);
    assert.deepEqual(streams(pdf), streams(baseline));
    for (const [index, page] of pdf.getPages().entries()) {
      assert.deepEqual(page.getSize(), baseline.getPage(index).getSize());
      const body = page.node.lookup(PDFName.of("Contents"));
      const control = baseline.getPage(index).node.lookup(PDFName.of("Contents"));
      assert.ok(body instanceof PDFRawStream && control instanceof PDFRawStream);
      assert.deepEqual(decodePDFRawStream(body).decode(), decodePDFRawStream(control).decode());
    }
  }
});

for (const [route, extension] of [["file", "odt"], ["bytes", "odt"], ["sync", "docx"]] as const) it(`accepts unwrapped document-target booleans through the ${route} API`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/word-pdf-targets/source.${extension}`, import.meta.url)));
  for (const option of [true, false]) {
    const pdf = await PDFDocument.load(await convert(source, extension, option, route));
    assert.deepEqual(links(pdf).filter(link => link.uri).map(link => link.uri), reference.cases.find(row => row.format === extension && row.option === `convert-${option}`)!.uris);
  }
});

it("preserves explicitly exported named destinations while rewriting document links", async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/word-pdf-targets/source.odt", import.meta.url)));
  const outputs: PDFDocument[] = [];
  for (const enabled of [false, true]) {
    const files = new Map([["/input.odt", source.slice()]]);
    const filter = {ConvertOOoTargetToPDFTarget: enabled, ExportBookmarksToPDFDestination: true, ExportBookmarks: false};
    const result = await runSofficeCli(["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(filter)}`, "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), source);
    outputs.push(await PDFDocument.load(files.get("/input.pdf")!));
  }
  const [baseline, converted] = outputs;
  assert.deepEqual(converted!.catalog.lookup(PDFName.of("Dests"), PDFDict).toString(), baseline!.catalog.lookup(PDFName.of("Dests"), PDFDict).toString());
  assert.deepEqual(links(converted!).filter(link => !link.uri), links(baseline!).filter(link => !link.uri));
  assert.deepEqual(links(converted!).filter(link => link.uri).map(link => link.uri), reference.cases.find(row => row.format === "odt" && row.option === "convert-true")!.uris);
});

for (const route of ["command", "sync"]) it(`rewrites only the URL path extension across storage boundaries (${route})`, async () => {
  const long = "https://example.org/" + "é".repeat(2050);
  const pairs = [
    ["https://example.org/guide.ODM?next=other.odt#guide.odm", "https://example.org/guide.pdf?next=other.odt#guide.odm"],
    ["https://example.org/guide.txt?next=other.odt#guide.odm", "https://example.org/guide.txt?next=other.odt#guide.odm"],
    ["https://example.org/dir.odt/guide", "https://example.org/dir.odt/guide"],
    ["https://example.odt", "https://example.odt"],
    ["https://example.org/guide.odt/", "https://example.org/guide.odt/"],
    ...[4093, 4094, 4095, 4096].map(length => {
      const prefix = "https://example.org/".padEnd(length, "x");
      return [`${prefix}.oDt?name=keep.odt#keep.odm`, `${prefix}.pdf?name=keep.odt#keep.odm`];
    }),
    [`${long}.odm#é.odt`, `${long}.pdf#é.odt`]
  ];
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text>${pairs.map(([uri], index) => `<text:p><text:a xlink:href="${uri}">Link ${index}</text:a></text:p>`).join("")}</office:text></office:body></office:document-content>`)});
  const pdf = await PDFDocument.load(await convert(source, "odt", true, route));
  assert.deepEqual(links(pdf).map(link => link.uri), pairs.map(pair => pair[1]));
});

for (const mode of ["cancel", "output-limit"]) it(`preserves source, existing output and cleanup on document-target ${mode}`, async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/word-pdf-targets/source.odt", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel document-target export");
  try {
    await writeFuseFile(fs, "/input.odt", source);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"ConvertOOoTargetToPDFTarget":true}', "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

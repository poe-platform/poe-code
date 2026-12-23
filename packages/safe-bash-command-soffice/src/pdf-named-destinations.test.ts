import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream} from "pdf-lib";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/pdf-named-destinations/${name}`, import.meta.url));
const reference = JSON.parse(fixture("wasm.json").toString()) as {cases: {
  kind: string; option: string; inputSHA256: string;
  namedDestinations: Record<string, {page: number; to: number[]; zoom: number}>;
  outlines: [number, string, number][];
}[]};

async function convert(kind: string, filter: Record<string, unknown>, route = "command") {
  const input = fixture(`source.${kind}`), fs = createMemoryFuseFileSystem(), path = `/source.${kind}`;
  const files = new Map([[path, input]]), args = ["--headless", "--convert-to", Object.keys(filter).length ? `pdf:writer_pdf_Export:${JSON.stringify(filter)}` : "pdf", path];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, path, input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.ok(input.equals(await readFuseFile(fs, path)));
    assert.deepEqual(files.get(path), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      route === "bytes" || route === "sync" ? [path.slice(1)] : [path.slice(1), "source.pdf"].sort());
    return PDFDocument.load(route === "bytes" || route === "sync" ? files.get("/source.pdf")! : await readFuseFile(fs, "/source.pdf"), {updateMetadata: false});
  } finally {await fs.destroy();}
}

function destination(pdf: PDFDocument, value: PDFArray) {
  const page = pdf.getPages().findIndex(page => page.ref.toString() === value.get(0)?.toString());
  assert.ok(page >= 0, "destination must resolve to an exported page");
  assert.equal(value.get(1), PDFName.of("XYZ"));
  return {page, to: [value.lookup(2, PDFNumber).asNumber(), value.lookup(3, PDFNumber).asNumber()], zoom: value.get(4)?.toString() === "null" ? 0 : value.lookup(4, PDFNumber).asNumber()};
}

function namedDestinations(pdf: PDFDocument) {
  const result: Record<string, ReturnType<typeof destination>> = {};
  const dests = pdf.catalog.lookupMaybe(PDFName.of("Dests"), PDFDict);
  for (const [name] of dests?.entries() ?? []) result[name.decodeText()] = destination(pdf, dests!.lookup(name, PDFArray));
  return result;
}

function outlines(pdf: PDFDocument) {
  const result: [number, string, number][] = [];
  const root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  for (let ref = root?.get(PDFName.of("First")); ref instanceof PDFRef;) {
    const item = pdf.context.lookup(ref, PDFDict), dest = item.lookup(PDFName.of("Dest"), PDFArray);
    result.push([1, item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), pdf.getPages().findIndex(page => page.ref.toString() === dest.get(0)?.toString()) + 1]);
    ref = item.get(PDFName.of("Next"));
  }
  return result;
}

function links(pdf: PDFDocument) {
  return pdf.getPages().map(page => {
    const entries = page.node.Annots();
    return Array.from({length: entries?.size() ?? 0}, (_, index) => {
      const link = entries!.lookup(index, PDFDict), direct = link.lookupMaybe(PDFName.of("Dest"), PDFArray);
      if (direct) return {rect: link.lookup(PDFName.of("Rect"))!.toString(), target: destination(pdf, direct)};
      const action = link.lookup(PDFName.of("A"), PDFDict);
      return {rect: link.lookup(PDFName.of("Rect"))!.toString(), target: action.get(PDFName.of("S")) === PDFName.of("GoTo")
        ? destination(pdf, action.lookup(PDFName.of("D"), PDFArray)) : action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText()};
    });
  });
}

function contents(pdf: PDFDocument, page: number) {
  const stream = pdf.getPage(page).node.lookup(PDFName.of("Contents"));
  assert.ok(stream instanceof PDFRawStream);
  return decodePDFRawStream(stream).decode();
}

for (const kind of ["docx", "odt"]) it(`exports recorded ${kind} named destinations independently of outlines`, async () => {
  const baseline = await convert(kind, {});
  for (const recorded of reference.cases.filter(row => row.kind === kind)) {
    assert.equal(createHash("sha256").update(fixture(`source.${kind}`)).digest("hex"), recorded.inputSHA256);
    const filter = recorded.option === "default" ? {} : {
      ExportBookmarksToPDFDestination: {type: "boolean", value: recorded.option === "named-false" ? "false" : "true"},
      ...(recorded.option === "named-no-outline" ? {ExportBookmarks: {type: "boolean", value: "false"}} : {})
    };
    const pdf = recorded.option === "default" ? baseline : await convert(kind, filter);
    assert.deepEqual(namedDestinations(pdf), recorded.namedDestinations, recorded.option);
    assert.deepEqual(outlines(pdf), recorded.outlines, recorded.option);
    assert.equal(pdf.getPageCount(), 2);
    assert.equal(pdf.getTitle(), baseline.getTitle());
    assert.deepEqual(links(pdf), links(baseline));
    for (let page = 0; page < 2; page++) assert.deepEqual(contents(pdf, page), contents(baseline, page));
  }
  assert.equal(links(baseline)[0]!.length, 8);
  assert.deepEqual(links(baseline)[1]!.map(link => link.target), [{page: 0, to: [72, 720], zoom: 0}]);
});

for (const route of ["bytes", "file"]) it(`supports boolean options through the ${route} API`, async () => {
  const expected = reference.cases.find(row => row.kind === "odt" && row.option === "named-true")!.namedDestinations;
  assert.deepEqual(namedDestinations(await convert("odt", {ExportBookmarksToPDFDestination: true}, route)), expected);
  assert.deepEqual(namedDestinations(await convert("odt", {ExportBookmarksToPDFDestination: false}, route)), {});
});

for (const kind of ["docx", "odt"]) it(`exports authored ${kind} destinations through the synchronous API without changing paint`, async () => {
  const baseline = await convert(kind, {}, "sync");
  for (const recorded of reference.cases.filter(row => row.kind === kind)) {
    assert.equal(createHash("sha256").update(fixture(`source.${kind}`)).digest("hex"), recorded.inputSHA256);
    const filter = recorded.option === "default" ? {} : {
      ExportBookmarksToPDFDestination: {type: "boolean", value: recorded.option === "named-false" ? "false" : "true"},
      ...(recorded.option === "named-no-outline" ? {ExportBookmarks: {type: "boolean", value: "false"}} : {})
    };
    const pdf = await convert(kind, filter, "sync"), names = namedDestinations(pdf);
    assert.equal(pdf.getPageCount(), baseline.getPageCount());
    if (kind === "docx") {
      assert.equal(pdf.getPageCount(), 2);
      assert.deepEqual(names, recorded.namedDestinations);
    } else {
      // Buffered ODT pagination is qualified separately. Check the first
      // destination against the recording and resolve every name to a real page.
      assert.deepEqual(Object.keys(names).sort(), Object.keys(recorded.namedDestinations).sort());
      assert.deepEqual(names.ChapterOne, recorded.namedDestinations.ChapterOne);
    }
    assert.deepEqual(outlines(pdf), recorded.option === "named-no-outline" ? [] : outlines(baseline));
    assert.deepEqual(links(pdf), links(baseline));
    assert.equal(pdf.context.lookup(pdf.context.trailerInfo.Info)?.toString(), baseline.context.lookup(baseline.context.trailerInfo.Info)?.toString());
    const streams = (document: PDFDocument) => document.context.enumerateIndirectObjects()
      .flatMap(([, object]) => object instanceof PDFRawStream ? [createHash("sha256").update(decodePDFRawStream(object).decode()).digest("hex")] : []);
    assert.deepEqual(streams(pdf), streams(baseline));
    for (let page = 0; page < pdf.getPageCount(); page++) {
      assert.deepEqual(pdf.getPage(page).getSize(), baseline.getPage(page).getSize());
      assert.deepEqual(contents(pdf, page), contents(baseline, page));
    }
  }
});

for (const kind of ["docx", "odt"]) it(`keeps synchronous ${kind} bookmark offsets within authored text independently of headings`, async () => {
  const body = kind === "docx" ? '<w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">Start </w:t></w:r><w:bookmarkStart w:id="1" w:name="Middle"/><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/></w:rPr><w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/><w:bookmarkStart w:id="2" w:name="End"/><w:bookmarkEnd w:id="2"/></w:p>'
    : '<text:p text:style-name="Body">  Start <text:bookmark-start text:name="Middle"/>Target<text:bookmark-end text:name="Middle"/><text:bookmark text:name="End"/></text:p>';
  const xml = kind === "docx" ? `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
    : `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:font-face-decls><style:font-face style:name="Courier" style:font-family="Courier New"/></office:font-face-decls><office:automatic-styles><style:style style:name="Body" style:family="paragraph"><style:text-properties style:font-name="Courier" fo:font-size="12pt"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`;
  const source = createStoredZipArchive({[kind === "docx" ? "word/document.xml" : "content.xml"]: new TextEncoder().encode(xml)});
  const files = new Map([[`/source.${kind}`, source.slice()]]);
  const result = runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"ExportBookmarksToPDFDestination":true,"ExportBookmarks":false}', `/source.${kind}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get(`/source.${kind}`), source);
  const bytes = files.get("/source.pdf")!, pdf = await PDFDocument.load(bytes);
  const names = namedDestinations(pdf);
  assert.deepEqual(Object.keys(names).sort(), ["End", "Middle"]);
  assert.equal(names.Middle!.page, 0);
  assert.equal(names.End!.page, 0);
  assert.ok(Math.abs(names.Middle!.to[0]! - (kind === "docx" ? 115.2 : 97.2)) < 0.02, JSON.stringify(names));
  assert.ok(Math.abs(names.End!.to[0]! - (kind === "docx" ? 158.4 : 140.4)) < 0.02, JSON.stringify(names));
  assert.equal(names.Middle!.to[1], names.End!.to[1]);
  assert.deepEqual(outlines(pdf), []);
  assert.equal(PdfDocument.load(bytes).getPage(0).extractText().trim(), "Start Target");
});

for (const [range, order] of [["2", [1]], ["2,1,2", [1, 0, 1]]] as const) it(`maps synchronous named destinations to selected pages (${range})`, async () => {
  const baseline = await convert("docx", {ExportBookmarksToPDFDestination: true}, "sync");
  const pdf = await convert("docx", {ExportBookmarksToPDFDestination: true, PageRange: range}, "sync");
  assert.equal(Object.keys(namedDestinations(baseline)).length, 2);
  const expected = Object.fromEntries(Object.entries(namedDestinations(baseline)).flatMap(([name, dest]) => {
    const page = order.findIndex(source => source === dest.page);
    return page < 0 ? [] : [[name, {...dest, page}]];
  }));
  assert.deepEqual(namedDestinations(pdf), expected);
});

for (const [range, order] of [["2", [1]], ["2,1,2", [1, 0, 1]]] as const) it(`maps named destinations to selected pages (${range})`, async () => {
  const baseline = await convert("odt", {ExportBookmarksToPDFDestination: true});
  const pdf = await convert("odt", {ExportBookmarksToPDFDestination: true, PageRange: range, UseTaggedPDF: true});
  const expected = Object.fromEntries(Object.entries(namedDestinations(baseline)).flatMap(([name, dest]) => {
    const page = order.findIndex(source => source === dest.page);
    return page < 0 ? [] : [[name, {...dest, page}]];
  }));
  assert.deepEqual(namedDestinations(pdf), expected);
  for (const [index, source] of order.entries()) {
    assert.equal(pdf.getPage(index).getWidth(), baseline.getPage(source).getWidth());
    assert.equal(pdf.getPage(index).getHeight(), baseline.getPage(source).getHeight());
  }
  assert.equal(pdf.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict).get(PDFName.of("Type")), PDFName.of("StructTreeRoot"));
  assert.deepEqual(links(pdf).map(page => page.filter(link => typeof link.target !== "string").map(link => link.target)),
    range === "2" ? [[]] : [[{page: 1, to: [72, 720], zoom: 0}], [], [{page: 1, to: [72, 720], zoom: 0}]]);
});

for (const failure of ["output limit", "cancellation"]) it(`preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("source.odt"), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/source.odt", input);
    await writeFuseFile(fs, "/source.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"ExportBookmarksToPDFDestination":true}', "/source.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.ok(input.equals(await readFuseFile(fs, "/source.odt")));
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.odt", "source.pdf"]);
  } finally {await fs.destroy();}
});

for (const cancel of [false, true]) it(`streams spilled bookmark names with bounded reads (cancel=${cancel})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), context = {fs, cwd: "/", env: {}, signal: controller.signal};
  const storage = new PagedStorage(context, 1), pdf = new RetainedPdf(storage, context), encoder = new TextEncoder();
  try {
    for (let index = 0; index < 300; index++) {
      const name = encoder.encode(`Bookmark_${index}`);
      await pdf.bookmark({position: await storage.append(name), size: name.length}, index, 720);
    }
    await pdf.finishPage();
    const read = storage.read.bind(storage);
    t.mock.method(storage, "read", async (position: number, size: number) => {
      assert.ok(size <= 16384, "metadata reads must stay bounded");
      const bytes = await read(position, size);
      if (cancel && new TextDecoder().decode(bytes).startsWith("Bookmark_")) controller.abort();
      return bytes;
    });
    const save = () => pdf.save({creator: "test", filterOptions: '{"ExportBookmarksToPDFDestination":true}'});
    if (cancel) await assert.rejects(save, {name: "AbortError"});
    else {
      const output = await save(), chunks: Uint8Array[] = [];
      for await (const chunk of output.read()) chunks.push(chunk);
      const actual = namedDestinations(await PDFDocument.load(Buffer.concat(chunks)));
      assert.equal(Object.keys(actual).length, 300);
      for (let index = 0; index < 300; index++) assert.deepEqual(actual[`Bookmark_${index}`], {page: 0, to: [index, 720], zoom: 0});
    }
  } finally {await storage.close(); await fs.destroy();}
});

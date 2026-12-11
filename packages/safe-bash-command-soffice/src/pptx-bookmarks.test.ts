import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/slide-bookmarks/named.pptx", import.meta.url)));
const expected = [{title: "First summary", page: 0}, {title: "Next steps", page: 1}];
const input = createStoredZipArchive(Object.fromEntries(expected.map(({title}, index) => [
  `ppt/slides/slide${index + 1}.xml`, new TextEncoder().encode(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="${title}"><p:spTree/></p:cSld></p:sld>`)
])));

async function bookmarks(bytes: Uint8Array, pages: number) {
  const pdf = await PDFDocument.load(bytes), result: {title: string; page: number}[] = [];
  assert.equal(pdf.getPageCount(), pages);
  const root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (!root) return result;
  let previous: PDFRef | undefined;
  for (let ref = root.get(PDFName.of("First")); ref instanceof PDFRef;) {
    const item = pdf.context.lookup(ref, PDFDict);
    assert.equal(pdf.context.lookup(item.get(PDFName.of("Parent"))), root);
    assert.equal(item.get(PDFName.of("Prev")), previous);
    assert.equal(item.has(PDFName.of("First")), false);
    const destination = item.lookup(PDFName.of("Dest"), PDFArray);
    const page = pdf.getPages().findIndex(page => page.ref === destination.get(0));
    assert.ok(page >= 0, "bookmark must target an exported page");
    result.push({title: item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), page});
    previous = ref;
    ref = item.get(PDFName.of("Next"));
  }
  assert.equal(root.get(PDFName.of("Last")), previous);
  assert.equal(root.lookup(PDFName.of("Count"), PDFNumber).asNumber(), result.length);
  return result;
}

async function convert(source: Uint8Array, filter?: Record<string, unknown>, sync = false) {
  const args = ["--headless", "--convert-to", filter ? `pdf:impress_pdf_Export:${JSON.stringify(filter)}` : "pdf", "/input.pptx"];
  if (sync) {
    const files = new Map([["/input.pptx", source]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.pptx"), source);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally { await fs.destroy(); }
}

it("matches named-slide navigation from the LibreOffice WASM reference", async () => {
  // Actual @matbee/libreoffice-converter 2.7.2 output, reporting LibreOffice 24.8.8.
  assert.deepEqual(await bookmarks(readFileSync(new URL("./fixtures/slide-bookmarks/wasm.pdf", import.meta.url)), 2), expected);
  assert.deepEqual(await bookmarks(await convert(fixture), 2), expected);
});

for (const sync of [false, true]) {
  for (const value of [undefined, true, "true", false, "false"]) it(`exports named slide bookmarks (${sync ? "sync" : "command"}, ${JSON.stringify(value)})`, async () => {
    const filter = value === undefined ? undefined : {ExportBookmarks: {type: "boolean", value}};
    assert.deepEqual(await bookmarks(await convert(input, filter, sync), 2), value === false || value === "false" ? [] : expected);
  });
  for (const [range, targets] of [["2", [{title: "Next steps", page: 0}]], ["2,1", [{title: "First summary", page: 1}, {title: "Next steps", page: 0}]]] as const)
    it(`remaps slide bookmarks to PageRange ${range} (${sync ? "sync" : "command"})`, async () => {
      const filter = {PageRange: {type: "string", value: range}};
      assert.deepEqual(await bookmarks(await convert(input, filter, sync), targets.length), targets);
      assert.deepEqual(await bookmarks(await convert(input, {...filter, ExportBookmarks: false}, sync), targets.length), []);
    });
}

const encode = (value: string) => new TextEncoder().encode(value);
function deck() {
  return createStoredZipArchive(Object.fromEntries([
    ["Hidden first", "0"], ["Résumé &amp; 日本語 𠮷", "1"], ["Hidden middle", "false"], ["Last slide", "true"]
  ].map(([name, show], index) => [`ppt/slides/slide${index + 1}.xml`, encode(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" show="${show}"><p:cSld name="${name}"><p:spTree/></p:cSld></p:sld>`)])));
}

it("omits hidden-slide bookmarks and retains Unicode names even for empty slides", async () => {
  assert.deepEqual(await bookmarks(await convert(deck()), 2), [{title: "Résumé & 日本語 𠮷", page: 0}, {title: "Last slide", page: 1}]);
  assert.deepEqual(await bookmarks(await convert(deck(), {PageRange: "2"}), 1), [{title: "Last slide", page: 0}]);
});

it("includes named hidden slides when existing ExportHiddenSlides behavior enables them", async () => {
  assert.deepEqual(await bookmarks(await convert(deck(), {ExportHiddenSlides: true}), 4), [
    {title: "Hidden first", page: 0}, {title: "Résumé & 日本語 𠮷", page: 1}, {title: "Hidden middle", page: 2}, {title: "Last slide", page: 3}
  ]);
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and previous output on bookmark ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.pptx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

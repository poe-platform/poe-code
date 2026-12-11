import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/odp-pages/two-slides.odp", import.meta.url)));
const expected = [{title: "Page1", page: 0}, {title: "Page2", page: 1}];

async function bookmarks(bytes: Uint8Array, pages: number) {
  const pdf = await PDFDocument.load(bytes), result: {title: string; page: number}[] = [];
  assert.equal(pdf.getPageCount(), pages);
  const root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  let previous: PDFRef | undefined;
  for (let ref = root?.get(PDFName.of("First")); ref instanceof PDFRef;) {
    const item = pdf.context.lookup(ref, PDFDict), destination = item.lookup(PDFName.of("Dest"), PDFArray);
    assert.equal(pdf.context.lookup(item.get(PDFName.of("Parent"))), root);
    assert.equal(item.get(PDFName.of("Prev")), previous);
    assert.equal(item.has(PDFName.of("First")), false);
    const page = pdf.getPages().findIndex(page => page.ref === destination.get(0));
    assert.ok(page >= 0, "bookmark must target an exported page");
    result.push({title: item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), page});
    previous = ref; ref = item.get(PDFName.of("Next"));
  }
  if (root) {
    assert.equal(root.get(PDFName.of("Last")), previous);
    assert.equal(root.lookup(PDFName.of("Count"), PDFNumber).asNumber(), result.length);
  }
  return result;
}

async function convert(source: Uint8Array, filter?: Record<string, unknown>, file = false) {
  const args = ["--headless", "--convert-to", filter ? `pdf:impress_pdf_Export:${JSON.stringify(filter)}` : "pdf", "/input.odp"];
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", source);
    let stderr = "";
    const stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr: errors}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr: errors
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally { await fs.destroy(); }
}

it("matches named ODP slide navigation in the LibreOffice WASM reference", async () => {
  assert.deepEqual(await bookmarks(readFileSync(new URL("./fixtures/odp-pages/wasm.pdf", import.meta.url)), 2), expected);
  assert.deepEqual(await bookmarks(await convert(fixture), 2), expected);
});

for (const file of [false, true]) {
  for (const value of [undefined, true, "true", false, "false"]) it(`exports ODP slide names without changing content or dimensions (${file ? "file" : "command"}, ${JSON.stringify(value)})`, async () => {
    const output = await convert(fixture, value === undefined ? undefined : {ExportBookmarks: {type: "boolean", value}}, file);
    const pdf = PdfDocument.load(output);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540], [720, 540]]);
    assert.deepEqual(pdf.getPages().map(page => page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")), ["SLIDE 1 marker", "SLIDE 2 marker"]);
    assert.deepEqual(await bookmarks(output, 2), value === false || value === "false" ? [] : expected);
  });
  for (const [range, targets] of [["2", [{title: "Page2", page: 0}]], ["2,1", [{title: "Page1", page: 1}, {title: "Page2", page: 0}]]] as const)
    it(`remaps ODP bookmarks to PageRange ${range} (${file ? "file" : "command"})`, async () => {
      const filter = {PageRange: {type: "string", value: range}};
      assert.deepEqual(await bookmarks(await convert(fixture, filter, file), targets.length), targets);
      assert.deepEqual(await bookmarks(await convert(fixture, {...filter, ExportBookmarks: false}, file), targets.length), []);
    });
}

const encode = (value: string) => new TextEncoder().encode(value);
function deck(pages: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:text="text" xmlns:presentation="presentation" xmlns:table="table"><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`)});
}

it("keeps Unicode names on empty slides and omits unnamed, empty-name and hidden slides", async () => {
  const input = deck('<draw:page draw:name="Hidden" presentation:visibility="hidden"/><draw:page draw:name="Résumé &amp; 日本語 𠮷"/><draw:page><text:p>Not a slide name</text:p></draw:page><draw:page draw:name=""><text:p>Not a name either</text:p></draw:page><draw:page draw:name="Last slide"/>');
  assert.deepEqual(await bookmarks(await convert(input), 4), [{title: "Résumé & 日本語 𠮷", page: 0}, {title: "Last slide", page: 3}]);
  assert.deepEqual(await bookmarks(await convert(input, {PageRange: "4,1"}), 2), [{title: "Résumé & 日本語 𠮷", page: 1}, {title: "Last slide", page: 0}]);
});

it("attaches slide names to pages beginning with tables", async () => {
  const input = deck('<draw:page draw:name="Table slide"><table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table></draw:page>');
  const output = await convert(input);
  assert.equal(PdfDocument.load(output).extractText().trim(), "Cell");
  assert.deepEqual(await bookmarks(output, 1), [{title: "Table slide", page: 0}]);
});

it("streams slide names longer than a storage read without losing Unicode", async () => {
  const title = "Résumé 日本語 𠮷 ".repeat(1500);
  assert.deepEqual(await bookmarks(await convert(deck(`<draw:page draw:name="${title}"/>`)), 1), [{title, page: 0}]);
});

it("decodes slide-name XML references once", async () => {
  assert.deepEqual(await bookmarks(await convert(deck('<draw:page draw:name="A &#38;amp; &#x1F642;"/>')), 1), [{title: "A &amp; 🙂", page: 0}]);
});

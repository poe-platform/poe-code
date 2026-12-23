import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-internal-hyperlink-fields.json" with {type: "json"};

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink-fields/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["output", "source.docx"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["source.pdf"]);
    return await readFuseFile(fs, "/output/source.pdf");
  } finally {await fs.destroy();}
}
async function checkLinks(output: Uint8Array, expected: typeof reference.cases[number]) {
  const pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), expected.pages);
  assert.equal(pdf.getPage(1).node.Annots()?.size() ?? 0, 0);
  const annotations = pdf.getPage(0).node.Annots();
  assert.equal(annotations?.size() ?? 0, expected.links.length);
  for (const [index, recorded] of expected.links.entries()) {
    const link = annotations!.lookup(index, PDFDict), action = link.lookup(PDFName.of("A"), PDFDict);
    assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
    assert.equal(action.has(PDFName.of("URI")), false);
    const destination = action.lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(recorded.page).ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    // Writer rounds the prefix position differently by less than a tenth of a point.
    for (const at of [2, 3]) assert.ok(Math.abs(destination.lookup(at, PDFNumber).asNumber() - recorded.destination[at - 2]!) < 0.1);
    const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    for (const [edge, value] of recorded.rect.entries()) assert.ok(Math.abs(rect[edge]! - value) < 0.01, `rectangle edge ${edge}: ${rect[edge]} vs ${value}`);
    const linkedText = display.getPage(0).evaluateDisplayList().glyphs.filter(glyph => {
      const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
      return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
    }).map(glyph => glyph.unicode).join("");
    assert.equal(linkedText, "Open guide", "only the field result is clickable");
  }
  for (const [page, text] of ["Before Open guide after.", "Before target Destination after target."].entries())
    assert.equal(display.getPage(page).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), text);
  return display;
}

for (const expected of reference.cases) it(`matches recorded WASM PDF field links: ${expected.name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch link destinations");});
  const input = fixture(expected.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const display = await checkLinks(await convert(input), expected);
  if (expected.name.endsWith("simple") || expected.name.endsWith("complex")) {
    const control = PdfDocument.load(await convert(fixture("internal-body-element")));
    for (let page = 0; page < expected.pages; page++) {
      const paint = display.getPage(page).evaluateDisplayList({hideAnnotations: true});
      const canonical = control.getPage(page).evaluateDisplayList({hideAnnotations: true});
      assert.deepEqual({...paint, annotations: []}, {...canonical, annotations: []}, "field and element labels retain identical layout and styling");
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const route of ["bytes", "file"]) it(`preserves an internal field through the ${route} PDF API`, async () => {
  const input = fixture("internal-body-complex"), expected = reference.cases.find(entry => entry.name === "internal-body-complex")!;
  const args = ["--convert-to", "pdf", "/source.docx"];
  if (route === "bytes") {
    const files = new Map([["/source.docx", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    await checkLinks(files.get("/source.pdf")!, expected);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/source.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      await checkLinks(await readFuseFile(fs, "/source.pdf"), expected);
    } finally {await fs.destroy();}
  }
});

for (const mode of ["cancel", "output limit"] as const) it(`keeps internal field PDF output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("internal-body-simple"), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});

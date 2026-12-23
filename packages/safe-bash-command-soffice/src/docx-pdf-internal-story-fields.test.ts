import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-internal-story-fields.json" with {type: "json"};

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

for (const expected of reference.cases) it(`matches recorded WASM PDF story field links: ${expected.name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch link destinations");});
  const input = fixture(expected.name), canonicalInput = fixture(expected.control);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  assert.equal(createHash("sha256").update(canonicalInput).digest("hex"), expected.controlSHA256);
  const output = await convert(input), pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
  const canonical = PdfDocument.load(await convert(canonicalInput));
  assert.equal(pdf.getPageCount(), expected.pages.length);
  for (const [index, page] of pdf.getPages().entries()) {
    const recorded = expected.pages[index]!, paint = display.getPage(index).evaluateDisplayList();
    assert.equal(paint.glyphs.map(glyph => glyph.unicode).join(""), recorded.text.split("\n").join(""));
    const control = canonical.getPage(index).evaluateDisplayList();
    assert.deepEqual({...paint, annotations: []}, {...control, annotations: []}, "field and element labels retain identical layout and styling");
    const annotations = page.node.Annots();
    assert.equal(annotations?.size() ?? 0, recorded.links.length);
    for (const [linkIndex, target] of recorded.links.entries()) {
      const link = annotations!.lookup(linkIndex, PDFDict), action = link.lookup(PDFName.of("A"), PDFDict);
      assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
      assert.equal(action.has(PDFName.of("URI")), false);
      const destination = action.lookup(PDFName.of("D"), PDFArray);
      assert.equal(destination.get(0).toString(), pdf.getPage(target.page).ref.toString());
      assert.equal(destination.get(1).toString(), "/XYZ");
      assert.ok(Math.abs(Number(destination.get(2).toString()) - target.to[0]!) < 0.1);
      assert.ok(Math.abs(page.getHeight() - Number(destination.get(3).toString()) - target.to[1]!) < 0.1);
      const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => Number(value.toString()));
      const bounds = [target.rect[0]!, page.getHeight() - target.rect[3]!, target.rect[2]!, page.getHeight() - target.rect[1]!];
      for (const [edge, value] of bounds.entries()) assert.ok(Math.abs(rect[edge]! - value) < 0.25, `rectangle edge ${edge}: ${rect[edge]} vs ${value}`);
      assert.equal(paint.glyphs.filter(glyph => {
        const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
        return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
      }).map(glyph => glyph.unicode).join(""), "Open guide", "only the field result is clickable");
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const mode of ["cancel", "output limit"] as const) it(`keeps internal story field PDF output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("internal-footer-complex"), previous = new TextEncoder().encode("previous PDF");
  const scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {
      filesystem, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});

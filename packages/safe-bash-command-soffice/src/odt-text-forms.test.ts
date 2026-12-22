import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument, PDFName, PDFString, PDFHexString, PDFTextField} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-text-forms/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-text-forms/${name}`, import.meta.url)));
async function convert(input: Uint8Array, format: string, route: "command" | "file" | "bytes" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "/input.odt"];
  if (route === "bytes") {
    const files = new Map([["/input.odt", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`exports recorded Writer text fields: ${sample.id}`, async () => {
  const input = fixture(sample.input);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await PDFDocument.load(await convert(input, sample.format)), fields = pdf.getForm().getFields();
  assert.equal(pdf.getPageCount(), sample.pages.length);
  assert.equal(fields.length, sample.pages.flat().length);
  let index = 0;
  for (const [pageIndex, expectedFields] of sample.pages.entries()) for (const expected of expectedFields) {
    const field = fields[index++]!;
    assert.ok(field instanceof PDFTextField);
    assert.equal(field.getName(), expected.name);
    assert.equal(field.getText(), expected.value);
    assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), expected.label);
    assert.equal(field.isReadOnly(), false);
    const widgets = field.acroField.getWidgets();
    assert.equal(widgets.length, 1);
    assert.equal(widgets[0]!.P()?.toString(), pdf.getPage(pageIndex).ref.toString());
    assert.ok(pdf.getPage(pageIndex).node.Annots()!.asArray().some(ref => ref.toString() === field.ref.toString()));
    const {x, y, width, height} = widgets[0]!.getRectangle(), pageHeight = pdf.getPage(pageIndex).getHeight();
    const rect = [x, pageHeight - y - height, x + width, pageHeight - y];
    rect.forEach((coordinate, i) => assert.ok(Math.abs(coordinate - expected.rect[i]!) < 0.06, `${sample.id}: ${rect} vs ${expected.rect}`));
    assert.ok(widgets[0]!.getAppearances()?.normal, "field has a normal appearance");
  }
  if (["single-forms-true", "empty-forms-true", "pair-forms-true", "two-pages-repeat"].includes(sample.id)) {
    fields.forEach((field, i) => (field as PDFTextField).setText(`Edited ${i + 1}`));
    const reopened = await PDFDocument.load(await pdf.save());
    assert.deepEqual(reopened.getForm().getFields().map(field => (field as PDFTextField).getText()), fields.map((_, i) => `Edited ${i + 1}`));
  }
});
for (const route of ["file", "bytes"] as const) it(`exports text fields through the ${route} API`, async () => {
  const sample = reference.cases.find(sample => sample.id === "pair-forms-true")!;
  const pdf = await PDFDocument.load(await convert(fixture(sample.input), sample.format, route));
  assert.deepEqual(pdf.getForm().getFields().map(field => [field.getName(), (field as PDFTextField).getText()]), [["Widget", "<NAME>"], ["_2", "<NAME>"]]);
});

const forms = 'pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}';
it("gives widgets precedence over placeholder paint and keeps surrounding page content", async () => {
  const input = fixture("single.odt");
  const body = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
  const original = body(await convert(input, "pdf"));
  for (const visible of [false, true]) {
    const format = `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: true, ExportPlaceholders: visible})}`;
    const bytes = await convert(input, format), pdf = await PDFDocument.load(bytes);
    const rect = pdf.getForm().getFields()[0]!.acroField.getWidgets()[0]!.getRectangle();
    const outside = body(bytes).filter(glyph => glyph.bbox[2] <= rect.x || glyph.bbox[0] >= rect.x + rect.width || glyph.bbox[3] <= rect.y || glyph.bbox[1] >= rect.y + rect.height);
    assert.deepEqual(outside, original);
    const borders = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().paths;
    assert.equal(borders.length, 1, "Writer paints the field's border on the page");
  }
  const painted = body(await convert(input, 'pdf:writer_pdf_Export:{"ExportFormFields":false,"ExportPlaceholders":true}'));
  assert.ok(painted.map(glyph => glyph.unicode).join("").includes("<NAME>"));
});
it("retains Unicode values, streamed help text and adjacent shaped fields", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const help = 'Help & "NaMé" '.repeat(500), escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Before <text:placeholder text:placeholder-type="text" text:description="${escape(help)}">NaMé</text:placeholder><text:placeholder text:placeholder-type="text"/> After</text:p></office:text></office:body></office:document-content>`)});
  const pdf = await PDFDocument.load(await convert(input, forms)), fields = pdf.getForm().getFields();
  assert.deepEqual(fields.map(field => (field as PDFTextField).getText()), ["<NaMé>", "<>"]);
  assert.equal(fields[0]!.acroField.dict.lookup(PDFName.of("TU"), PDFHexString).decodeText(), help);
  assert.equal(fields[1]!.acroField.dict.get(PDFName.of("TU")), undefined);
});
it("keeps form, page and structure objects independent on tagged repeated pages", async () => {
  const pdf = await PDFDocument.load(await convert(fixture("two-pages.odt"), 'pdf:writer_pdf_Export:{"ExportFormFields":true,"PageRange":"2,1,2","UseTaggedPDF":true}'));
  assert.ok(pdf.catalog.lookup(PDFName.of("StructTreeRoot")));
  const fields = pdf.getForm().getFields();
  assert.deepEqual(fields.map(field => (field as PDFTextField).getText()), ["<LAST>", "<NAME>", "<LAST>"]);
  fields.forEach((field, i) => assert.equal(field.acroField.getWidgets()[0]!.P()?.toString(), pdf.getPage(i).ref.toString()));
});

for (const failure of ["storage failure", "cancel field", "cancel publication", "input limit", "output limit"] as const)
it(`preserves source, destination and scratch cleanup on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("pair.odt"), previous = new TextEncoder().encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes(" /V <FEFF")) {
      reached = true;
      if (failure === "storage failure") throw reason;
      if (failure === "cancel field") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", forms, "/input.odt"], {filesystem: backing, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (failure === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(failure), diagnostic);}
    else await assert.rejects(pending, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
    if (!failure.endsWith("limit")) assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

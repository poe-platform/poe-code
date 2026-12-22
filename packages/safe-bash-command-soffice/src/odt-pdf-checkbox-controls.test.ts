import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PDFDocument, PDFDict, PDFStream, PDFName, PDFString, PDFHexString, PDFCheckBox} from "pdf-lib";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-pdf-checkbox-controls.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-checkbox-controls/${name}`, import.meta.url)));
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

const format = (option: string) => option === "default" ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: String(option === "forms-true")}})}`;
for (const sample of reference.cases) it(`exports recorded ODT checkbox controls: ${sample.input} ${sample.option}`, async () => {
  const input = fixture(sample.input);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await PDFDocument.load(await convert(input, format(sample.option))), fields = pdf.getForm().getFields();
  assert.equal(fields.length, sample.widgets.length);
  for (const expected of sample.widgets) {
    const field = fields[0]!;
    assert.ok(field instanceof PDFCheckBox);
    assert.equal(field.getName(), expected.name);
    assert.equal(field.isChecked(), expected.value === "Yes");
    assert.equal(field.acroField.getFlags(), expected.flags);
    assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), expected.label);
    assert.equal(field.acroField.dict.get(PDFName.of("DV"))?.toString(), `/${expected.value}`);
    const widget = field.acroField.getWidgets()[0]!;
    assert.equal(widget.getAppearanceState()?.toString(), `/${expected.value}`);
    assert.equal(widget.P()?.toString(), pdf.getPage(0).ref.toString());
    const normal = widget.getAppearances()!.normal;
    assert.ok(normal instanceof PDFDict);
    assert.deepEqual(normal.keys().map(key => key.toString()).sort(), ["/Off", "/Yes"]);
    for (const state of ["Off", "Yes"]) assert.ok(normal.lookup(PDFName.of(state), PDFStream));
    const {x, y, width, height} = widget.getRectangle();
    const rect = [x, pdf.getPage(0).getHeight() - y - height, x + width, pdf.getPage(0).getHeight() - y];
    rect.forEach((coordinate, i) => assert.ok(Math.abs(coordinate - expected.rect[i]!) < 0.06, `${rect} vs ${expected.rect}`));
    for (const checked of [false, true]) {
      if (checked) field.check(); else field.uncheck();
      const saved = await PDFDocument.load(await pdf.save({updateFieldAppearances: false}));
      const reopened = saved.getForm().getCheckBox(expected.name);
      assert.equal(reopened.isChecked(), checked);
      assert.equal(reopened.acroField.getWidgets()[0]!.getAppearanceState()?.toString(), checked ? "/Yes" : "/Off");
    }
  }
});
for (const route of ["file", "bytes"] as const) it(`exports checkbox controls through the ${route} API`, async () => {
  const pdf = await PDFDocument.load(await convert(fixture("checkbox-on.odt"), format("forms-true"), route));
  assert.equal(pdf.getForm().getCheckBox("Widget").isChecked(), true);
});
it("preserves authored glyphs in default and false exports", async () => {
  for (const state of ["on", "off"]) {
    const input = fixture(`checkbox-${state}.odt`);
    const display = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
    assert.deepEqual(display(await convert(input, format("forms-false"))), display(await convert(input, "pdf")));
  }
});

for (const failure of ["storage failure", "cancel field", "cancel publication", "input limit", "output limit"] as const)
it(`preserves source, destination and scratch cleanup on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("checkbox-on.odt"), previous = new TextEncoder().encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes(" /FT /Btn")) {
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
    const pending = runSofficeFileCli(["--convert-to", format("forms-true"), "/input.odt"], {filesystem: backing, signal: controller.signal,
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

it("keeps surrounding text in place when replacing the checkbox glyph", async () => {
  const input = fixture("checkbox-on.odt"), editable = await convert(input, format("forms-true"));
  const pdf = await PDFDocument.load(editable), rect = pdf.getForm().getFields()[0]!.acroField.getWidgets()[0]!.getRectangle();
  const outside = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.bbox[2] <= rect.x || glyph.bbox[0] >= rect.x + rect.width || glyph.bbox[3] <= rect.y || glyph.bbox[1] >= rect.y + rect.height);
  const before = outside(await convert(input, "pdf")), after = outside(editable);
  assert.deepEqual(after.map(glyph => glyph.unicode), before.map(glyph => glyph.unicode));
  after.forEach((glyph, i) => glyph.bbox.forEach((coordinate, axis) => assert.ok(Math.abs(coordinate - before[i]!.bbox[axis]!) < 0.06)));
});

it("keeps neighboring control types and states independent within bounded writes", async t => {
  const alias = "a".repeat(4095) + "🚀 &amp; &quot;".repeat(600);
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:body><office:text><text:p>Before <loext:content-control loext:checkbox="1" loext:checked="1" loext:id="12345" loext:alias="${alias}">☐</loext:content-control><loext:content-control loext:plain-text="true" loext:id="12346">Sam</loext:content-control><loext:content-control loext:checkbox="true" loext:checked="false" loext:id="12347">☒</loext:content-control><loext:content-control loext:checkbox="true" loext:id="12348">☒</loext:content-control> After</text:p></office:text></office:body></office:document-content>`)});
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const pdf = await PDFDocument.load(await convert(input, format("forms-true")));
  const fields = pdf.getForm().getFields();
  assert.deepEqual(fields.map(field => field.acroField.dict.get(PDFName.of("FT"))?.toString()), ["/Btn", "/Tx", "/Btn", "/Btn"]);
  assert.deepEqual(fields.map(field => field.getName()), ["Widget", "_2", "_3", "_4"]);
  assert.equal(new Set(fields.map(field => field.ref.toString())).size, 4);
  assert.deepEqual([0, 2, 3].map(i => (fields[i] as PDFCheckBox).isChecked()), [true, false, false]);
  assert.equal(fields[0]!.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), "a".repeat(4095) + '🚀 & "'.repeat(600));
  assert.equal(pdf.getForm().getTextField("_2").getText(), "Sam");
  pdf.getForm().getCheckBox("_3").check();
  const reopened = (await PDFDocument.load(await pdf.save({updateFieldAppearances: false}))).getForm();
  assert.deepEqual(["Widget", "_3", "_4"].map(name => reopened.getCheckBox(name).isChecked()), [true, true, false]);
  assert.equal(reopened.getTextField("_2").getText(), "Sam");
});

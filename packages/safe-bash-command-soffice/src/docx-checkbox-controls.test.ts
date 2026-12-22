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
import reference from "./fixtures/docx-checkbox-controls.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-text-controls/${name}`, import.meta.url)));
async function convert(input: Uint8Array, format: string, route: "command" | "file" | "bytes" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "/input.docx"];
  if (route === "bytes") {
    const files = new Map([["/input.docx", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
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
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

const format = (option: string) => option === "default" ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: String(option === "forms-true")}})}`;
for (const sample of reference.cases) it(`exports recorded DOCX checkbox controls: ${sample.input} ${sample.option}`, async () => {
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
  const pdf = await PDFDocument.load(await convert(fixture("checkbox-on.docx"), format("forms-true"), route));
  assert.equal(pdf.getForm().getCheckBox("Widget").isChecked(), true);
});
it("preserves authored glyphs in default and false exports", async () => {
  for (const state of ["on", "off"]) {
    const input = fixture(`checkbox-${state}.docx`);
    const display = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
    assert.deepEqual(display(await convert(input, format("forms-false"))), display(await convert(input, "pdf")));
  }
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`preserves the destination and closes checkbox storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const reason = new Error("checkbox cancelled"), input = fixture("checkbox-on.docx"), sentinel = new TextEncoder().encode("existing output");
  let injected = false;
  const read = PagedStorage.prototype.read;
  if (mode !== "budget") t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    const bytes = await read.call(this, position, length);
    if (decode(bytes) === "☒") {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw new Error("checkbox storage failed");
    }
    return bytes;
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", sentinel);
    let diagnostic = "";
    const execution = runSofficeFileCli(["--convert-to", format("forms-true"), "/input.docx"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(execution, error => error === reason);
    else if (mode === "budget") await assert.rejects(execution, /limit/i);
    else {assert.equal((await execution).exitCode, 1); assert.ok(diagnostic.includes("storage"), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("retains distinct checkbox, text and combo widgets on repeated output pages", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body><w:p>
    <w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="true"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>☒</w:t></w:r></w:sdtContent></w:sdt>
    <w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Alex</w:t></w:r></w:sdtContent></w:sdt>
    <w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="false"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>☐</w:t></w:r></w:sdtContent></w:sdt>
    <w:sdt><w:sdtPr><w:comboBox><w:listItem w:displayText="Sam"/></w:comboBox></w:sdtPr><w:sdtContent><w:r><w:t>Sam</w:t></w:r></w:sdtContent></w:sdt>
    </w:p></w:body></w:document>`)});
  const pdf = await PDFDocument.load(await convert(input, 'pdf:writer_pdf_Export:{"ExportFormFields":true,"PageRange":"1,1","UseTaggedPDF":true}'));
  const fields = pdf.getForm().getFields();
  assert.equal(fields.length, 8);
  assert.equal(new Set(fields.map(field => field.ref.toString())).size, 8);
  for (const [page, output] of pdf.getPages().entries()) {
    const selected = fields.slice(page * 4, page * 4 + 4);
    assert.deepEqual(selected.map(field => field.acroField.dict.get(PDFName.of("FT"))?.toString()), ["/Btn", "/Tx", "/Btn", "/Ch"]);
    assert.equal((selected[0] as PDFCheckBox).isChecked(), true);
    assert.equal((selected[2] as PDFCheckBox).isChecked(), false);
    assert.deepEqual(output.node.Annots()!.asArray().map(ref => ref.toString()), selected.map(field => field.ref.toString()));
    for (const field of selected) assert.equal(field.acroField.getWidgets()[0]!.P()?.toString(), output.ref.toString());
  }
});
it("keeps surrounding text in place when replacing the checkbox glyph", async () => {
  const input = fixture("checkbox-on.docx"), editable = await convert(input, format("forms-true"));
  const pdf = await PDFDocument.load(editable), rect = pdf.getForm().getFields()[0]!.acroField.getWidgets()[0]!.getRectangle();
  const outside = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.bbox[2] <= rect.x || glyph.bbox[0] >= rect.x + rect.width || glyph.bbox[3] <= rect.y || glyph.bbox[1] >= rect.y + rect.height);
  const before = outside(await convert(input, "pdf")), after = outside(editable);
  assert.deepEqual(after.map(glyph => glyph.unicode), before.map(glyph => glyph.unicode));
  after.forEach((glyph, i) => glyph.bbox.forEach((coordinate, axis) => assert.ok(Math.abs(coordinate - before[i]!.bbox[axis]!) < 0.06)));
});

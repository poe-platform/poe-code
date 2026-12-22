import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument, PDFName, PDFString, PDFHexString, PDFDropdown} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-pdf-dropdown.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-dropdown/${name}`, import.meta.url)));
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
for (const sample of reference.cases) it(`exports recorded selection-only DOCX dropdown: ${sample.input} ${sample.option}`, async () => {
  const input = fixture(sample.input);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await PDFDocument.load(await convert(input, format(sample.option))), fields = pdf.getForm().getFields();
  assert.equal(fields.length, sample.widgets.length);
  for (const [i, expected] of sample.widgets.entries()) {
    const field = fields[i]!;
    assert.ok(field instanceof PDFDropdown);
    assert.equal(field.getName(), expected.name);
    assert.equal(field.acroField.getFlags(), expected.flags);
    assert.equal(field.isEditable(), false);
    assert.deepEqual(field.getOptions(), expected.choices);
    assert.deepEqual(field.getSelected(), [expected.value]);
    assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), expected.label);
    assert.equal(field.acroField.dict.lookup(PDFName.of("DV"), PDFString, PDFHexString).decodeText(), expected.value);
    const widgets = field.acroField.getWidgets();
    assert.equal(widgets.length, 1);
    assert.equal(widgets[0]!.P()?.toString(), pdf.getPage(0).ref.toString());
    assert.ok(pdf.getPage(0).node.Annots()!.asArray().some(ref => ref.toString() === field.ref.toString()));
    const {x, y, width, height} = widgets[0]!.getRectangle();
    const rect = [x, pdf.getPage(0).getHeight() - y - height, x + width, pdf.getPage(0).getHeight() - y];
    rect.forEach((value, i) => assert.ok(Math.abs(value - expected.rect[i]!) < 0.06, `${rect} vs ${expected.rect}`));
    field.select(expected.choices.at(-1)!);
  }
  const reopened = await PDFDocument.load(await pdf.save());
  for (const [i, field] of reopened.getForm().getFields().entries()) {
    assert.ok(field instanceof PDFDropdown);
    assert.deepEqual(field.getSelected(), [sample.widgets[i]!.choices.at(-1)!]);
    assert.deepEqual(field.getOptions(), sample.widgets[i]!.choices);
    assert.equal(field.isEditable(), false);
  }
});
for (const route of ["file", "bytes"] as const) it(`exports DOCX dropdowns through the ${route} API`, async () => {
  const pdf = await PDFDocument.load(await convert(fixture("dropdown.docx"), format("forms-true"), route));
  const field = pdf.getForm().getFields()[0]!;
  assert.ok(field instanceof PDFDropdown);
  assert.deepEqual(field.getSelected(), ["Sam"]);
  assert.deepEqual(field.getOptions(), ["Alex", "Sam", "Taylor"]);
  assert.equal(field.isEditable(), false);
});

it("keeps default and explicit false exports as the same plain text", async () => {
  for (const name of ["dropdown", "dropdown-missing", "dropdown-empty"]) {
    const input = fixture(`${name}.docx`);
    const plain = PdfDocument.load(await convert(input, "pdf"));
    const disabled = PdfDocument.load(await convert(input, format("forms-false")));
    assert.equal(disabled.extractText(), plain.extractText());
    assert.deepEqual(disabled.getPage(0).renderToPng(), plain.getPage(0).renderToPng());
  }
});

it("matches Unicode and escaped display labels across runs without substituting stored tokens", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:sdt><w:sdtPr><w:alias w:val="Name &amp; choice"/><w:dropDownList><w:listItem w:displayText="A&amp;BÉ" w:value="token"/><w:listItem w:displayText="Other" w:value="other"/></w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>A&amp;</w:t></w:r><w:r><w:t>BÉ</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body></w:document>')});
  const pdf = await PDFDocument.load(await convert(input, format("forms-true")));
  assert.equal(pdf.getForm().getFields().length, 1);
  const field = pdf.getForm().getDropdown("Widget");
  assert.deepEqual(field.getSelected(), ["A&BÉ"]);
  assert.deepEqual(field.getOptions(), ["A&BÉ", "Other"]);
  assert.equal(field.isEditable(), false);
  assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), "Name & choice");
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`preserves the destination and closes dropdown storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const reason = new Error("dropdown cancelled"), input = fixture("dropdown.docx"), sentinel = new TextEncoder().encode("existing output");
  let injected = false;
  const read = PagedStorage.prototype.read;
  if (mode !== "budget") t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    const bytes = await read.call(this, position, length);
    if (decode(bytes) === "Alex") {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw new Error("dropdown storage failed");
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

it("compares retained labels in bounded chunks and prepends only unmatched text", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const prefix = "é".repeat(1100), current = `${prefix}Y`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>
    <w:sdt><w:sdtPr><w:dropDownList><w:listItem w:displayText="${prefix}X"/><w:listItem w:displayText="${current}"/></w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>${current}</w:t></w:r></w:sdtContent></w:sdt>
    <w:sdt><w:sdtPr><w:dropDownList><w:listItem w:displayText="${prefix}X"/></w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>${current}</w:t></w:r></w:sdtContent></w:sdt>
    </w:p></w:body></w:document>`)});
  const pdf = await PDFDocument.load(await convert(input, format("forms-true")));
  const fields = pdf.getForm().getFields();
  assert.ok(fields.length >= 2);
  for (const field of fields) {
    assert.ok(field instanceof PDFDropdown);
    assert.deepEqual(field.getSelected(), [current]);
    assert.equal(field.isEditable(), false);
    const choices = field.getOptions();
    assert.deepEqual(choices, choices[0] === current ? [current, `${prefix}X`] : [`${prefix}X`, current]);
  }
  assert.deepEqual((fields[0] as PDFDropdown).getOptions(), [`${prefix}X`, current]);
  assert.deepEqual((fields.at(-1) as PDFDropdown).getOptions(), [current, `${prefix}X`]);
});
it("keeps pixels outside dropdown fields unchanged before and after selecting a choice", async () => {
  const input = fixture("dropdown.docx"), ordinary = PdfDocument.load(await convert(input, "pdf"));
  const editable = await convert(input, format("forms-true")), pdf = await PDFDocument.load(editable);
  const field = pdf.getForm().getDropdown("Widget"), rect = field.acroField.getWidgets()[0]!.getRectangle();
  field.select("Taylor");
  const saved = await pdf.save();
  assert.deepEqual((await PDFDocument.load(saved)).getForm().getDropdown("Widget").getSelected(), ["Taylor"]);
  const before = ordinary.getPage(0).renderToBitmap({scale: 1});
  for (const bytes of [editable, saved]) {
    const after = PdfDocument.load(bytes).getPage(0).renderToBitmap({scale: 1});
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);
    for (const bitmap of [before, after]) {
      for (let y = Math.floor(ordinary.getPage(0).height - rect.y - rect.height) - 1; y <= Math.ceil(ordinary.getPage(0).height - rect.y) + 1; y++) {
        bitmap.data.fill(0, (y * bitmap.width + Math.floor(rect.x) - 1) * 4, (y * bitmap.width + Math.ceil(rect.x + rect.width) + 2) * 4);
      }
    }
    assert.deepEqual(after.data, before.data);
  }
});

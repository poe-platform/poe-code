import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PDFDocument, PDFDict, PDFStream, PDFName, PDFString, PDFHexString, PDFTextField} from "pdf-lib";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-text-controls/reference.json" with {type: "json"};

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
for (const sample of reference.cases) it(`exports recorded DOCX text controls: ${sample.input} ${sample.option}`, async () => {
  const input = fixture(sample.input);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await PDFDocument.load(await convert(input, format(sample.option))), fields = pdf.getForm().getFields();
  assert.equal(fields.length, sample.widgets.length);
  for (const [i, expected] of sample.widgets.entries()) {
    const field = fields[i]!;
    assert.ok(field instanceof PDFTextField);
    assert.equal(field.getName(), expected.name);
    assert.equal(field.getText(), expected.value);
    assert.equal(field.acroField.getFlags(), expected.flags);
    assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), expected.label);
    assert.equal(field.acroField.dict.lookup(PDFName.of("DV"), PDFString, PDFHexString).decodeText(), expected.value);
    assert.equal(field.isReadOnly(), false);
    const appearance = field.acroField.getDefaultAppearance()!;
    assert.ok(appearance.includes(`/${expected.font} ${expected.fontSize} Tf`), appearance);
    assert.ok(appearance.includes(`${expected.textColor.map(value => Number(value.toFixed(6))).join(" ")} rg`), appearance);
    const widgets = field.acroField.getWidgets();
    assert.equal(widgets.length, 1);
    const fontName = PDFName.of(expected.font);
    const resources = field.acroField.dict.lookup(PDFName.of("DR"), PDFDict).lookup(PDFName.of("Font"), PDFDict);
    assert.equal(resources.lookup(fontName, PDFDict).get(PDFName.of("BaseFont"))?.toString(), "/Times-Roman");
    const normal = widgets[0]!.getAppearances()!.normal;
    assert.ok(normal instanceof PDFStream);
    assert.equal(normal.dict.lookup(PDFName.of("Resources"), PDFDict).lookup(PDFName.of("Font"), PDFDict).get(fontName)?.toString(), resources.get(fontName)?.toString());
    assert.equal(widgets[0]!.P()?.toString(), pdf.getPage(0).ref.toString());
    assert.ok(pdf.getPage(0).node.Annots()!.asArray().some(ref => ref.toString() === field.ref.toString()));
    const {x, y, width, height} = widgets[0]!.getRectangle();
    const rect = [x, pdf.getPage(0).getHeight() - y - height, x + width, pdf.getPage(0).getHeight() - y];
    rect.forEach((coordinate, i) => assert.ok(Math.abs(coordinate - expected.rect[i]!) < 0.06, `${sample.input}: ${rect} vs ${expected.rect}`));
    field.setText(i ? "Lin" : "Ada");
  }
  const reopened = await PDFDocument.load(await pdf.save());
  assert.deepEqual(reopened.getForm().getFields().map(field => (field as PDFTextField).getText()), fields.map((_, i) => i ? "Lin" : "Ada"));
});
for (const route of ["file", "bytes"] as const) it(`exports DOCX text controls through the ${route} API`, async () => {
  const pdf = await PDFDocument.load(await convert(fixture("text-pair.docx"), format("forms-true"), route));
  assert.deepEqual(pdf.getForm().getFields().map(field => [field.getName(), (field as PDFTextField).getText()]), [["Widget", "Alex"], ["_2", "Sam"]]);
});

it("preserves ordinary and header text when controls are flattened", async () => {
  for (const name of ["text", "rich", "text-multiline", "text-styled", "header-control"]) {
    const input = fixture(`${name}.docx`);
    const before = await convert(input, "pdf"), after = await convert(input, format("forms-false"));
    const glyphs = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs(after), glyphs(before));
    assert.ok(glyphs(after).map(glyph => glyph.unicode).join("").includes("Alex"));
    if (name === "header-control") assert.deepEqual(glyphs(await convert(input, format("forms-true"))), glyphs(before));
  }
});
it("keeps surrounding page text in place when a widget replaces the control", async () => {
  const input = fixture("text.docx"), plain = await convert(input, "pdf"), editable = await convert(input, format("forms-true"));
  const pdf = await PDFDocument.load(editable), rect = pdf.getForm().getFields()[0]!.acroField.getWidgets()[0]!.getRectangle();
  const outside = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.bbox[2] <= rect.x || glyph.bbox[0] >= rect.x + rect.width || glyph.bbox[3] <= rect.y || glyph.bbox[1] >= rect.y + rect.height);
  const before = outside(plain), after = outside(editable);
  assert.deepEqual(after.map(glyph => glyph.unicode), before.map(glyph => glyph.unicode));
  after.forEach((glyph, i) => glyph.bbox.forEach((value, axis) => assert.ok(Math.abs(value - before[i]!.bbox[axis]!) < 0.06)));
  assert.equal(PdfDocument.load(editable).getPage(0).evaluateDisplayList().paths.length, 0, "text controls do not paint placeholder borders");
});
it("streams aliases and retains a single Unicode control across styled shaped runs", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const label = "Recipient & name ".repeat(3000);
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before </w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="${label.replaceAll("&", "&amp;")}"/></w:sdtPr><w:sdtContent><w:r><w:t>Na</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Mé</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t> After</w:t></w:r></w:p></w:body></w:document>`)});
  const pdf = await PDFDocument.load(await convert(input, format("forms-true"))), fields = pdf.getForm().getFields();
  assert.equal(fields.length, 1);
  assert.equal((fields[0] as PDFTextField).getText(), "NaMé");
  assert.equal(fields[0]!.acroField.dict.lookup(PDFName.of("TU"), PDFHexString).decodeText(), label);
});
for (const name of ["checkbox-off", "checkbox-on", "dropdown", "date"]) it(`leaves ${name} controls flattened`, async () => {
  const input = fixture(`${name}.docx`), bytes = await convert(input, format("forms-true"));
  assert.equal((await PDFDocument.load(bytes)).getForm().getFields().length, 0);
  assert.deepEqual(PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), PdfDocument.load(await convert(input, "pdf")).getPage(0).evaluateDisplayList());
});
for (const failure of ["storage failure", "cancel field", "cancel publication", "input limit", "output limit"] as const)
it(`preserves source, destination and scratch cleanup on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("text-pair.docx"), previous = new TextEncoder().encode("previous PDF"), scratch = new Set<unknown>();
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
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", format("forms-true"), "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (failure === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(failure), diagnostic);}
    else await assert.rejects(pending, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
    if (!failure.endsWith("limit")) assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

it("keeps a valid widget rectangle when the final line ends before the first", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before the control starts </w:t></w:r><w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Alex</w:t><w:br/><w:t>X</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body></w:document>`)});
  const pdf = await PDFDocument.load(await convert(input, format("forms-true")));
  const fields = pdf.getForm().getFields();
  assert.equal(fields.length, 1);
  assert.equal((fields[0] as PDFTextField).getText(), "Alex\nX");
  const rect = fields[0]!.acroField.getWidgets()[0]!.getRectangle();
  assert.ok(rect.width > 0 && rect.height > 20, JSON.stringify(rect));
});

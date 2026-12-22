import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument, PDFTextField, PDFName, PDFString, PDFHexString} from "pdf-lib";
import {PdfDocument, decodePdfString, dictGet} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-pdf-date/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function convert(input: Uint8Array, route: "command" | "file" | "bytes", enabled?: boolean) {
  const args = ["--headless", "--convert-to", enabled === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: String(enabled)}})}`, "/input.odt"];
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`retains the recorded editable date and format (${sample.id})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-pdf-date/${sample.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const bytes = await convert(input, "command", true), pdf = PdfDocument.load(bytes), fields = pdf.getFormFields();
  assert.equal(fields.length, 1);
  const field = fields[0]!;
  assert.equal(field.name, sample.name);
  assert.equal(field.type, "text");
  assert.equal(field.value, sample.value);
  const form = pdf.cos.resolveDict(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "AcroForm"))!;
  const widget = pdf.cos.resolveDict(pdf.cos.resolveArray(dictGet(form, "Fields"))!.items[0])!;
  for (const [key, expected] of [["DV", sample.value], ["TU", sample.label]]) {
    const value = pdf.cos.resolve(dictGet(widget, key!));
    assert.equal(value?.kind, "string");
    assert.equal(decodePdfString(value), expected);
  }
  const flags = pdf.cos.resolve(dictGet(widget, "Ff"));
  assert.equal(flags?.kind === "number" ? flags.value : 0, sample.flags);
  const rect = pdf.cos.resolveArray(dictGet(widget, "Rect"))!.items.map(node => {assert.equal(node.kind, "number"); return node.value;});
  const expected = [sample.rect[0]!, 792 - sample.rect[3]!, sample.rect[2]!, 792 - sample.rect[1]!];
  rect.forEach((value, index) => assert.ok(Math.abs(value - expected[index]!) < 0.15, `bound ${index}: ${value} vs ${expected[index]}`));
  const appearance = pdf.cos.resolve(dictGet(widget, "DA"));
  assert.equal(appearance?.kind, "string");
  assert.ok(decodePdfString(appearance).includes(`/${sample.font} ${sample.fontSize} Tf`));
  const actions = pdf.cos.resolveDict(dictGet(widget, "AA"))!;
  for (const [key, functionName] of [["F", "AFDate_FormatEx"], ["K", "AFDate_KeystrokeEx"]]) {
    const action = pdf.cos.resolveDict(dictGet(actions, key!))!;
    const script = pdf.cos.resolve(dictGet(action, "JS"));
    assert.equal(script?.kind, "string");
    assert.equal(decodePdfString(script), `${functionName}("${sample.format}");`);
  }
  const body = pdf.getPage(0).evaluateDisplayList();
  const outside = (glyph: typeof body.glyphs[number]) => glyph.matrix[4] < rect[0]! || glyph.matrix[4] > rect[2]! || glyph.baselineY < rect[1]! || glyph.baselineY > rect[3]!;
  const dateGlyphs = body.glyphs.filter(glyph => glyph.clipRect && !outside(glyph));
  assert.equal(dateGlyphs.map(glyph => glyph.unicode).join(""), sample.value);
  assert.ok(dateGlyphs.every(glyph => glyph.fontSize === sample.fontSize && glyph.fontName === "Times-Roman"));
  const independent = await PDFDocument.load(bytes);
  independent.getForm().getTextField(field.name).setText(sample.edited);
  const saved = await independent.save(), reopened = PdfDocument.load(saved);
  assert.equal(reopened.getFormFields()[0]!.value, sample.edited);
  assert.deepEqual(reopened.getPage(0).evaluateDisplayList().glyphs.filter(outside), body.glyphs.filter(outside));
  const edited = (await PDFDocument.load(saved)).getForm().getTextField(field.name);
  assert.equal(edited.getText(), sample.edited);
  assert.equal(edited.acroField.getFlags(), sample.flags);
  assert.equal(edited.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), sample.label);
  const metadata = edited.acroField.dict.lookup(PDFName.of("AA"));
  assert.equal(metadata?.toString(), independent.getForm().getTextField(field.name).acroField.dict.lookup(PDFName.of("AA"))?.toString());
});

it("preserves visible date text without fields for default and disabled export", async () => {
  for (const sample of reference.cases) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-pdf-date/${sample.id}.odt`, import.meta.url)));
    const ordinary = PdfDocument.load(await convert(input, "command")), disabled = PdfDocument.load(await convert(input, "command", false));
    assert.deepEqual(ordinary.getFormFields(), []);
    assert.deepEqual(disabled.getFormFields(), []);
    assert.ok(ordinary.extractText().includes(sample.value));
    assert.deepEqual(disabled.getPage(0).evaluateDisplayList(), ordinary.getPage(0).evaluateDisplayList());
  }
});

for (const route of ["file", "bytes"] as const) it(`exports editable dates through the ${route} route`, async () => {
  const sample = reference.cases[0]!, input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-pdf-date/${sample.id}.odt`, import.meta.url)));
  const pdf = PdfDocument.load(await convert(input, route, true));
  assert.equal(pdf.getFormFields().length, 1);
  assert.equal(pdf.getFormFields()[0]!.value, sample.value);
});

it("retains independent multi-run dates, font styling and quoted format data", async () => {
  const dateFormat = 'DD &quot;MÄRZ&quot; \\YYYY' + "d".repeat(2048);
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Date" style:family="text"><style:text-properties fo:font-size="14pt" fo:font-weight="bold" fo:font-style="italic"/></style:style></office:automatic-styles><office:body><office:text><text:p>Before <loext:content-control loext:date="true" loext:date-format="${dateFormat}" loext:current-date="2000-01-01" loext:alias="First &amp; date" loext:id="1"><text:span text:style-name="Date">Authored</text:span><text:span text:style-name="Date"> display</text:span></loext:content-control> between <loext:content-control loext:date="1" loext:date-format="dd/MM/yyyy" loext:id="2">18/12/2026</loext:content-control> after <loext:content-control loext:date="false">ordinary</loext:content-control></text:p></office:text></office:body></office:document-content>`)});
  const bytes = await convert(input, "command", true), pdf = await PDFDocument.load(bytes);
  const fields = pdf.getForm().getFields().filter(field => field instanceof PDFTextField && !field.isMultiline());
  assert.equal(fields.length, 2);
  assert.notEqual(fields[0]!.getName(), fields[1]!.getName());
  const first = pdf.getForm().getTextField(fields[0]!.getName());
  assert.equal(first.getText(), "Authored display");
  assert.equal(first.acroField.getFlags(), 0);
  assert.ok(first.acroField.getDefaultAppearance()?.includes("/HeBO 14 Tf"), first.acroField.getDefaultAppearance());
  assert.equal(first.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), "First & date");
  const parsed = PdfDocument.load(bytes), form = parsed.cos.resolveDict(dictGet(parsed.cos.resolveDict(parsed.cos.rootRef)!, "AcroForm"))!;
  const widget = parsed.cos.resolveDict(parsed.cos.resolveArray(dictGet(form, "Fields"))!.items[0])!;
  const actions = parsed.cos.resolveDict(dictGet(widget, "AA"))!;
  for (const [key, name] of [["F", "AFDate_FormatEx"], ["K", "AFDate_KeystrokeEx"]]) {
    const action = parsed.cos.resolveDict(dictGet(actions, key!))!;
    const script = parsed.cos.resolve(dictGet(action, "JS"));
    assert.equal(script?.kind, "string");
    assert.equal(decodePdfString(script), `${name}(${JSON.stringify('dd "mÄrz" \\yyyy' + "d".repeat(2048))});`);
  }
  first.setText("Edited date");
  const reopened = (await PDFDocument.load(await pdf.save())).getForm();
  assert.equal(reopened.getTextField(first.getName()).getText(), "Edited date");
  assert.equal(reopened.getTextField(fields[1]!.getName()).getText(), "18/12/2026");
  assert.ok(parsed.extractText().includes("ordinary"));
});

for (const failure of ["storage failure", "cancel storage", "cancel publication", "output budget"] as const)
it(`preserves date source, destination and scratch cleanup on ${failure}`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-pdf-date/date.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(failure), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("004100460044006100740065005f0046006f0072006d0061007400450078")) {
      reached = true;
      if (failure === "storage failure") throw reason;
      if (failure === "cancel storage") controller.abort(reason);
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
    const pending = createSofficeCommand({limits: failure === "output budget" ? {maxOutputBytes: 1} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}', "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure), diagnostic);
    } else if (failure === "output budget") await assert.rejects(async () => await pending, error => error instanceof Error && error.message.toLowerCase().includes("limit"));
    else await assert.rejects(async () => await pending, error => error === reason);
    if (failure !== "output budget") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

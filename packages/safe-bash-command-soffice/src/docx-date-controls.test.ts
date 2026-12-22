import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePdfString, dictGet} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-date-controls/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function convert(input: Uint8Array, route: "command" | "file" | "bytes", enabled?: boolean) {
  const args = ["--headless", "--convert-to", enabled === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: String(enabled)}})}`, "/input.docx"];
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`retains the recorded editable date and format (${sample.id})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-date-controls/${sample.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await convert(input, "command", true), fields = pdf.getFormFields();
  assert.equal(fields.length, 1);
  const field = fields[0]!;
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
  pdf.setFormField(field.name, sample.edited);
  const reopened = PdfDocument.load(pdf.save());
  assert.equal(reopened.getFormFields()[0]!.value, sample.edited);
  assert.deepEqual(reopened.getPage(0).evaluateDisplayList().glyphs.filter(outside), body.glyphs.filter(outside));
});

it("preserves visible date text without fields for default and disabled export", async () => {
  for (const sample of reference.cases) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-date-controls/${sample.id}.docx`, import.meta.url)));
    const ordinary = await convert(input, "command"), disabled = await convert(input, "command", false);
    assert.deepEqual(ordinary.getFormFields(), []);
    assert.deepEqual(disabled.getFormFields(), []);
    assert.ok(ordinary.extractText().includes(sample.value));
    assert.deepEqual(disabled.getPage(0).evaluateDisplayList(), ordinary.getPage(0).evaluateDisplayList());
  }
});

for (const route of ["file", "bytes"] as const) it(`exports editable dates through the ${route} route`, async () => {
  const sample = reference.cases[0]!, input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-date-controls/${sample.id}.docx`, import.meta.url)));
  const pdf = await convert(input, route, true);
  assert.equal(pdf.getFormFields().length, 1);
  assert.equal(pdf.getFormFields()[0]!.value, sample.value);
});

it("keeps authored date text and quotes the format as data", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:sdt><w:sdtPr><w:date w:fullDate="2026-12-18T00:00:00Z"><w:dateFormat w:val="DD &quot;MÄRZ&quot; \\YYYY"/></w:date></w:sdtPr><w:sdtContent><w:r><w:t>Authored display</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body></w:document>')});
  const pdf = await convert(input, "command", true);
  assert.equal(pdf.getFormFields()[0]!.value, "Authored display");
  const form = pdf.cos.resolveDict(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "AcroForm"))!;
  const widget = pdf.cos.resolveDict(pdf.cos.resolveArray(dictGet(form, "Fields"))!.items[0])!;
  const actions = pdf.cos.resolveDict(dictGet(widget, "AA"))!;
  const action = pdf.cos.resolveDict(dictGet(actions, "F"))!;
  const script = pdf.cos.resolve(dictGet(action, "JS"));
  assert.equal(script?.kind, "string");
  assert.equal(decodePdfString(script), `AFDate_FormatEx(${JSON.stringify('dd "mÄrz" \\yyyy')});`);
});

for (const failure of ["storage failure", "cancel storage", "cancel publication"] as const)
it(`preserves date source, destination and scratch cleanup on ${failure}`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-date-controls/date.docx", import.meta.url)));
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
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}', "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === reason);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

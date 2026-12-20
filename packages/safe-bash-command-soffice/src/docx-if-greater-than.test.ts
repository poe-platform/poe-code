import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxConditionalInstruction, DocxBodyFields} from "./docx-body-fields.js";
import {renderDocxStory, type DocxStoryPart} from "./docx-stories.js";
import {rtfTextSteps} from "./rtf-text.js";
import references from "./fixtures/docx-if-greater-than/expected.json" with {type: "json"};
import scientificReferences from "./fixtures/docx-if-scientific/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(attribute => attribute.name === "text:c")?.value ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Original simple/complex > and <= witnesses and < controls. Reference ODT/RTF rereads
// restore the exact > and <= IF instructions and PDF branches. These tests check the
// export contract and recorded body glyph positions, not live rereads or story parity.
// Scientific operands and decimal controls share these recorded glyph layouts.
// Their recorded evidence covers direct exports only, not ODT/RTF rereads.
// The synchronous > witnesses use the same inputs and recorded WASM glyph layouts.
for (const [directory, cases] of [["docx-if-greater-than", references.cases], ["docx-if-scientific", scientificReferences.cases]] as const)
for (const reference of cases) for (const format of ["odt", "rtf", "pdf"] as const)
for (const route of format === "pdf" && reference.name.startsWith("gt-") ? ["command", "sync"] : ["command"])
it(`matches recorded numeric IF ${reference.name} in ${format} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(route === "sync" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
    const output = route === "sync" ? files.get(`/output/source.${format}`)! : await readFuseFile(fs, `/output/source.${format}`);
    if (format === "odt") {
      const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")!), {retainContent: true}))];
      const fields = nodes.filter(node => node.name === "text:conditional-text");
      assert.equal(fields.length, 1);
      assert.deepEqual(Object.fromEntries(fields[0]!.attributes.map(attribute => [attribute.name, attribute.value])), reference.attributes);
      assert.equal(text(fields[0]!), reference.cache);
      assert.equal(fields[0]!.children.length, 0);
      const body = text(nodes.find(node => node.name === "office:text")!);
      assert.ok(body.includes("Decision: Old result End."), body);
      assert.ok(body.includes("Body page two."), body);
    } else if (format === "rtf") {
      const rtf = decode(output);
      assert.ok(rtf.includes(`{\\*\\fldinst ${reference.instruction}}`), rtf);
      assert.equal(rtf.split("\\fldinst IF ").length - 1, 1);
      const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
      let step = parser.next(), presentation = "";
      while (!step.done) {
        const event = step.value;
        let value: number | undefined;
        if (event.kind === "read") value = output[event.position];
        else if (event.kind === "group-write") groups.set(event.index, event.value);
        else if (event.kind === "group-read") value = groups.get(event.index);
        else if (event.kind === "color-write") colors.set(event.index, event.value);
        else if (event.kind === "color-read") value = colors.get(event.index);
        else if (event.kind === "text") presentation += event.value;
        step = parser.next(value);
      }
      assert.equal(presentation, "Decision: Old result End.\nBody page two.\n");
      assert.ok(rtf.includes("Body page two."), rtf);
      assert.equal(rtf.split("\\page\n").length - 1, 1);
    } else {
      const pdf = PdfDocument.load(output);
      const pages = references.layouts[reference.layout as keyof typeof references.layouts];
      assert.equal(pdf.pageCount, pages.length);
      for (const [index, expected] of pages.entries()) {
        const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
        assert.equal(page.extractText().trim(), expected.text);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
        assert.equal(glyphs.length, expected.x.length);
        for (const [at, glyph] of glyphs.entries()) {
          assert.ok(Math.abs(glyph.matrix[4] - expected.x[at]!) < 0.001, `page ${index + 1} glyph ${at} x`);
          assert.ok(Math.abs(glyph.matrix[5] - expected.y) < 0.001, `page ${index + 1} glyph ${at} y`);
          assert.equal(glyph.fontSize, expected.fontSize);
          assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
        }
      }
    }
    if (route === "sync") {
      const txt = runSofficeCliSync(["--convert-to", "txt", "/source.docx"], files);
      assert.equal(txt.exitCode, 0, txt.stderr);
      assert.deepEqual(files.get("/source.txt"), encode("\ufeffDecision: Old result End.\n\nBody page two.\n"));
      assert.deepEqual(files.get("/source.docx"), original);
    }
  } finally {await fs.destroy();}
});

it("admits only bounded numeric <, > and <= IF with the existing quoted branches", () => {
  for (const operator of ["<", ">", "<="] as const) {
    const condition = `+2.5\t${operator}  -.5`;
    const instruction = `IF ${condition} "A \\"quoted\\" > B" "" \\* MERGEFORMAT`.padEnd(256);
    const expected = {condition, whenTrue: 'A "quoted" > B', whenFalse: ""};
    assert.deepEqual(docxConditionalInstruction(instruction), expected);
    const fields = new DocxBodyFields();
    fields.marker("begin");
    for (const char of instruction) fields.addInstruction(char);
    fields.marker("separate");
    assert.equal(fields.document?.name, "conditional-text");
    if (fields.document?.name === "conditional-text") assert.deepEqual(fields.document.conditional, expected);
    assert.equal(docxConditionalInstruction(instruction + " "), undefined);
  }
  for (const condition of ["1 < = 2", "1 <== 2", '1 "<=" 2', "1<=2", "1 <= 2 < 3", "1 = 2", "1 <> 2", "x > y", '"2" > "1"', "1e > 1", "Infinity > 1", "1>2", "1 > > 2", "1 > .", "1 > 2 < 3"])
    assert.equal(docxConditionalInstruction(`IF ${condition} "Yes" "No"`), undefined, condition);
  for (const instruction of ['IF 2 > 1 "Unclosed', 'IF 2 > 1 "Yes" "No" extra', 'IF 2 > 1 "Yes" "No"'.padEnd(257)]) {
    const fields = new DocxBodyFields();
    fields.marker("begin");
    for (const char of instruction) fields.addInstruction(char);
    fields.marker("separate");
    assert.equal(fields.document, undefined);
    assert.equal(docxConditionalInstruction(instruction), undefined);
  }
});

for (const fixture of ["docx-if-greater-than/gt-true-complex", "docx-if-greater-than/le-true-complex", "docx-if-scientific/positive-complex"])
for (const format of ["odt", "rtf", "pdf"] as const)
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ${fixture} ${format} bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const saved = encode("previous output"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    const value = decode(bytes);
    if (format === "pdf" ? value === "Approved branch" : value.includes(format === "rtf" ? "\\fldinst IF " : "<text:conditional-text")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, `/source.${format}`, saved);
    const pending = runSofficeFileCli(["--convert-to", format, "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit" && format === "rtf") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, `/source.${format}`), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", `source.${format}`].sort());
  } finally {await backing.destroy();}
});

// Shared evaluator consistency only; the recorded oracle cases above are body fields.
it("selects the same numeric branches before shared story layout without changing caches", () => {
  for (const [condition, selected] of [["1 <= 2", "Approved branch"], ["2 <= 2", "Approved branch"], ["3 <= 2", "Rejected branch"], ["2 > 1", "Approved branch"], ["1 > 2", "Rejected branch"], ["2 > 2", "Rejected branch"], ["1 < 2", "Approved branch"], ["2 < 1", "Rejected branch"]]) {
    const field: DocxStoryPart<never> = {text: "Old result", conditional: {condition: condition!, whenTrue: "Approved branch", whenFalse: "Rejected branch"}, bold: true};
    const parts = [{text: "Before\t"}, field, {text: " After\n"}];
    const actual = renderDocxStory(parts, 200, 792, 1, 1);
    assert.ok(actual.length > 0);
    assert.deepEqual(actual, renderDocxStory([{text: "Before\t"}, {text: selected!, bold: true}, {text: " After\n"}], 200, 792, 1, 1));
    assert.equal(field.text, "Old result");
  }
});

it("preserves bounded scientific IF operand spelling and split instructions", () => {
  for (const operator of ["<", ">"]) for (const [left, right] of [["1e3", "2"], ["1E-3", "2"], ["2.5e+2", "300"], ["+2.5E+02", "-.5e-1"], ["1", "2e3"]]) {
    const condition = `${left}\t${operator}  ${right}`;
    const instruction = `IF ${condition} "Approved branch" "Rejected branch" \\* MERGEFORMAT`.padEnd(256);
    const expected = {condition, whenTrue: "Approved branch", whenFalse: "Rejected branch"};
    assert.deepEqual(docxConditionalInstruction(instruction), expected);
    const fields = new DocxBodyFields();
    fields.marker("begin");
    for (const char of instruction) fields.addInstruction(char);
    fields.marker("separate");
    assert.equal(fields.document?.name, "conditional-text");
    if (fields.document?.name === "conditional-text") assert.deepEqual(fields.document.conditional, expected);
    assert.equal(docxConditionalInstruction(instruction + " "), undefined);
  }
});

it("keeps malformed scientific IF operands opaque on either side", () => {
  for (const operand of ["e3", ".e3", "1e", "1E+", "1e-", "1e+-3", "1e--3", "1e2.3", "1e2e3", "1..2e3", "1e 3", "1e+ 3", "0x1e3", "NaN", "Infinity", '"1e3"']) {
    for (const condition of [`${operand} < 2`, `2 > ${operand}`]) {
      const instruction = `IF ${condition} "Yes" "No"`;
      assert.equal(docxConditionalInstruction(instruction), undefined, instruction);
      const fields = new DocxBodyFields();
      fields.marker("begin");
      for (const char of instruction) fields.addInstruction(char);
      fields.marker("separate");
      assert.equal(fields.document, undefined, instruction);
    }
  }
});

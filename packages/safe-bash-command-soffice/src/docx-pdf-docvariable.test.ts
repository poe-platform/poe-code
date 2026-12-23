import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import inputs from "./fixtures/docx-odt-docvariable/reference.json" with {type: "json"};
import reference from "./fixtures/docx-odt-docvariable/pdf-reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);

for (const expected of reference.cases) it(`resolves recorded body DOCVARIABLE in PDF: ${expected.id}`, async () => {
  const fixture = inputs.cases.find(input => input.id === expected.id)!;
  assert.equal(fixture.inputSHA256, expected.inputSHA256);
  const source = createStoredZipArchive(Object.fromEntries(Object.entries(fixture.parts).map(([name, value]) => [name, encode(value)])));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, expected.pages.length);
    for (const [index, recorded] of expected.pages.entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], recorded.size);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), recorded.text);
      assert.ok(glyphs.every(glyph => glyph.fontName === recorded.font && glyph.fontSize === recorded.fontSize));
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - recorded.origin[0]!) < 0.15);
      assert.ok(Math.abs(page.height - glyphs[0]!.matrix[5] - recorded.origin[1]!) < 0.15);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(name: string, cache: string, complex: boolean) {
  const instruction = escape(`DOCVARIABLE "${name}"`);
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function document(body: string, variables?: {name: string; value: string}[]) {
  const parts = {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`,
    "docProps/custom.xml": '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property name="Missing" pid="2" fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}"><vt:lpwstr>Wrong metadata</vt:lpwstr></property></Properties>',
    ...(variables ? {"word/settings.xml": `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docVars>${variables.map(({name, value}) => `<w:docVar w:name="${escape(name)}" w:val="${escape(value)}"/>`).join("")}</w:docVars></w:settings>`} : {})
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));
}

for (const complex of [false, true]) it(`resolves empty and split DOCVARIABLE caches before PDF layout (${complex ? "complex" : "simple"})`, async () => {
  const value = "Approved & confirmed ".repeat(30).trimEnd();
  const source = document(run("Before|") + field("projectlabel", run("Old", "<w:i/><w:color w:val=\"0000FF\"/>") + run(" variable"), complex) + run("|After|")
    + field("Empty", run("stale"), complex) + run("|") + field("ProjectLabel", "", complex) + run("|")
    + field("Missing", run("Old ") + run("variable"), complex), [{name: "ProjectLabel", value}, {name: "Empty", value: ""}]);
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const glyphs = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs).flat();
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text.replaceAll(" ", ""), `Before|${value}|After||${value}|Old variable`.replaceAll(" ", ""));
  const start = glyphs.findIndex(glyph => glyph.unicode === "|") + 1;
  const resolved = glyphs.slice(start, glyphs.findIndex((glyph, index) => index >= start && glyph.unicode === "|"));
  assert.ok(resolved.length && resolved.every(glyph => glyph.fontName.includes("Italic") && glyph.color.b === 1));
  assert.ok(new Set(resolved.map(glyph => glyph.matrix[5])).size > 1, "defined value wraps before painting");
  assert.deepEqual(files.get("/input.docx"), source);
});

it("keeps missing DOCVARIABLE caches without settings or a matching variable", async () => {
  const source = document(field("Missing", run("Old ") + run("variable"), true) + run("|") + field("Missing", run("Old variable"), false));
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Old variable|Old variable");
});

for (const mode of ["storage failure", "cancel value", "cancel publication", "output limit"] as const)
it(`keeps DOCVARIABLE PDF atomic and bounded on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = document(field("ProjectLabel", run("Old variable"), true), [{name: "ProjectLabel", value: "Resolved value ".repeat(mode === "storage failure" || mode === "cancel value" ? 1500 : 2)}]);
  const previous = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).startsWith("Resolved value")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel value") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", source);
    await writeFuseFile(backing, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

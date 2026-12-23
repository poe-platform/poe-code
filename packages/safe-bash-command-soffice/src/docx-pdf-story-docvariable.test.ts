import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import inputs from "./fixtures/docx-odt-story-docvariable/reference.json" with {type: "json"};
import reference from "./fixtures/docx-odt-story-docvariable/pdf-reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const input = (parts: Record<string, string>) => createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));

for (const expected of reference.cases) it(`resolves recorded PDF story DOCVARIABLE: ${expected.id}`, async () => {
  const fixture = inputs.cases.find(sample => sample.id === expected.id)!;
  assert.equal(fixture.inputSHA256, expected.inputSHA256);
  const source = input(fixture.parts), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, expected.pages.length);
    for (const [index, recorded] of expected.pages.entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], recorded.size);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), recorded.spans.map(span => span.text).join(""));
      let offset = 0;
      for (const span of recorded.spans) {
        const run = glyphs.slice(offset, offset + span.text.length), first = run[0]!;
        assert.ok(Math.abs(first.matrix[4] - span.origin[0]!) < 0.15);
        assert.ok(Math.abs(page.height - first.baselineY - span.origin[1]!) < 0.15);
        assert.ok(run.every(glyph => glyph.fontName.includes(span.font) && Math.abs(glyph.fontSize - span.size) < 0.01));
        assert.ok(run.every(glyph => glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
        offset += span.text.length;
      }
    }
    const files = new Map([["/input.docx", source]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/input.txt"), encode("\ufeffBody page one.\nBody page two.\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paint = '<w:i/><w:color w:val="0000FF"/>';
function field(name: string, cache: string, complex: boolean) {
  return complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>DOC</w:instrText></w:r><w:r><w:instrText>VARIABLE "${name}"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr>${paint}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="DOCVARIABLE ${name}">${cache}</w:fldSimple>`;
}
for (const fixture of inputs.cases) it(`resolves case variants, empty and split caches once with story formatting: ${fixture.id}`, async () => {
  const complex = fixture.id.includes("complex"), parts: Record<string, string> = {...fixture.parts};
  const value = "Approved &amp; confirmed ".repeat(8).trimEnd(), display = value.replaceAll("&amp;", "&");
  parts["word/settings.xml"] = parts["word/settings.xml"]!.replace('w:val="Approved plan"', `w:val="${value}"`).replace('</w:docVars>', '<w:docVar w:name="Empty" w:val=""/></w:docVars>');
  const tag = fixture.story === "header" ? "hdr" : "ftr";
  parts[`word/parity-${fixture.story}.xml`] = `<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>`
    + run("Before|", "<w:b/>") + field("projectlabel", run("Old ") + run("variable", paint), complex) + run("|After|", "<w:b/>")
    + field("Empty", run("stale"), complex) + run("|") + field("ProjectLabel", "", complex) + run("|")
    + field("Missing", run("Old ") + run("variable", paint), complex) + `</w:p></w:${tag}>`;
  const source = input(parts), files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text.replaceAll(" ", ""), `Before|${display}|After||${display}|Old variableBody page ${page ? "two" : "one"}.`.replaceAll(" ", ""));
    const end = glyphs.findIndex((glyph, index) => index > 6 && glyph.unicode === "|");
    const resolved = glyphs.slice(7, end);
    assert.ok(resolved.length && resolved.every(glyph => glyph.fontName.includes("Italic") && glyph.color.b === 1));
    assert.ok(new Set(resolved.map(glyph => glyph.baselineY)).size > 1, "resolved value wraps in the story");
    assert.ok(glyphs.slice(0, 7).every(glyph => glyph.fontName.includes("Bold") && glyph.color.b === 0));
  }
  assert.deepEqual(files.get("/input.docx"), source);
});

it("keeps missing-variable story caches when document settings are absent", async () => {
  const parts: Record<string, string> = {...inputs.cases[0]!.parts};
  delete parts["word/settings.xml"];
  const files = new Map([["/input.docx", input(parts)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  for (let index = 0; index < 2; index++)
    assert.equal(pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), `Project: Old variable End.Body page ${index ? "two" : "one"}.`);
});

for (const mode of ["cancel", "publish failure", "output limit", "oversized value"] as const)
it(`keeps PDF story DOCVARIABLE bounded and publication atomic on ${mode}`, async () => {
  const parts: Record<string, string> = {...inputs.cases[0]!.parts};
  if (mode === "oversized value") parts["word/settings.xml"] = parts["word/settings.xml"]!.replace("Approved plan", "Resolved value ".repeat(10000));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const source = input(parts), previous = encode("previous PDF"), failure = new Error(mode);
  let diagnostic = "", reached = false;
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      reached = true;
      if (mode === "publish failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "oversized value") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("header/footer does not fit"), diagnostic);
    } else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.equal(reached, mode === "cancel" || mode === "publish failure");
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

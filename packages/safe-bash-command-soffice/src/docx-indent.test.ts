import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (properties: string, text = "Target paragraph</w:t><w:br/><w:t>Continuation line") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Anchor before")}${paragraph(text, properties)}${paragraph("Anchor after")}<w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
});
const modes = ["sync", "async", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, mode: typeof modes[number] | "file") {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
      command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), ...io
    });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.equal("stderr" in result ? result.stderr : stderr, "");
  const command = mode !== "sync" && mode !== "async";
  assert.deepEqual(command ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), command ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
  return PdfDocument.load(command ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
}

for (const mode of modes) if (mode !== "libreoffice")
it(`preserves DOCX paragraph geometry against one unindented control (${mode})`, async t => {
  const control = await convert(fixture(""), mode);
  for (const [name, properties, first, continuation, page] of [
    ["absent", "", 0, 0, 0],
    ["neutral", '<w:ind w:left="0" w:firstLine="0" w:hanging="0"/>', 0, 0, 0],
    ["left", '<w:ind w:left="1440"/>', 72, 72, 0],
    ["first line", '<w:ind w:firstLine="720"/>', 36, 0, 0],
    ["hanging", '<w:ind w:left="720" w:hanging="720"/>', 0, 36, 0],
    ["hanging overrides first line", '<w:ind w:left="720" w:firstLine="1440" w:hanging="720"/>', 0, 36, 0],
    ["page break", '<w:pageBreakBefore/>', 0, 0, 1],
    ["indented page break", '<w:ind w:left="1440" w:firstLine="720"/><w:pageBreakBefore/>', 108, 72, 1]
  ] as const) await t.test(`preserves DOCX ${name} paragraph geometry (${mode})`, async () => {
    const pdf = await convert(fixture(properties), mode);
    assert.equal(pdf.pageCount, page + 1);
    const controlGlyphs = control.getPage(0).evaluateDisplayList().glyphs;
    const beforeY = controlGlyphs[0]!.baselineY;
    const before = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.baselineY === beforeY);
    assert.deepEqual(before, controlGlyphs.filter(g => g.baselineY === beforeY));
    const pageOffset = page ? beforeY - controlGlyphs.find(g => g.unicode === "T")!.baselineY : 0;
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    for (const [character, delta] of [["T", first], ["C", continuation]] as const) {
      const actual = glyphs.find(g => g.unicode === character)!;
      const expected = controlGlyphs.find(g => g.unicode === character)!;
      assert.ok(actual, character);
      assert.ok(Math.abs(actual.matrix[4] - expected.matrix[4] - delta) < 1e-10);
      assert.ok(Math.abs(actual.baselineY - (expected.baselineY + pageOffset)) < 0.002);
    }
    const afterY = controlGlyphs.at(-1)!.baselineY;
    assert.deepEqual(glyphs.filter(g => Math.abs(g.baselineY - (afterY + pageOffset)) < 0.002).map(g => [g.unicode, g.matrix[4]]), controlGlyphs.filter(g => g.baselineY === afterY).map(g => [g.unicode, g.matrix[4]]));
    assert.equal(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).join(""), controlGlyphs.map(g => g.unicode).join(""));
  });
});

for (const mode of [...modes, "file"] as const) it(`uses the remaining paragraph width when wrapping (${mode})`, async () => {
  const pdf = await convert(fixture('<w:ind w:left="720" w:firstLine="720"/>', "Word ".repeat(40)), mode);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode === "W");
  const lines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.ok(lines.length > 1);
  assert.equal(glyphs[0]!.matrix[4], 126.1);
  for (const y of lines.slice(1)) assert.equal(glyphs.find(g => g.baselineY === y)!.matrix[4], 90.1);
  // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, Arial 11pt,
  // Letter with 54pt margins: first/continuation/final lines contain 14/16/10.
  assert.deepEqual(lines.map(y => glyphs.filter(g => g.baselineY === y).length), [14, 16, 10]);
});

for (const mode of modes) it(`keeps a paragraph's continuation indent across an explicit page break (${mode})`, async () => {
  const pdf = await convert(fixture('<w:ind w:left="720" w:firstLine="720"/>', 'Target</w:t><w:br w:type="page"/><w:t>Continuation'), mode);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "T")!.matrix[4], 126.1);
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.find(g => g.unicode === "C")!.matrix[4], 90.1);
});

for (const mode of modes) it(`keeps explicit zero indentation identical to absent indentation (${mode})`, async () => {
  const text = "Word ".repeat(40);
  const absent = await convert(fixture("", text), mode);
  const neutral = await convert(fixture('<w:ind w:left="0" w:firstLine="0" w:hanging="0"/>', text), mode);
  assert.deepEqual(neutral.getPage(0).evaluateDisplayList(), absent.getPage(0).evaluateDisplayList());
});

for (const mode of modes) for (const attributes of ['w:left="oops"', 'w:firstLine="-1"', 'w:hanging="1.5"', 'w:left="10080"', 'w:firstLine="10080"', `w:left="${"9".repeat(65)}"`])
it(`rejects invalid or unusable paragraph indents atomically (${mode}, ${attributes})`, async () => {
  const input = fixture(`<w:ind ${attributes}/>`), original = input.slice(), sentinel = new TextEncoder().encode("Existing PDF");
  const files = new Map([["/doc.docx", input], ["/doc.pdf", sentinel]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", sentinel);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
      command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
  assert.notEqual(result.exitCode, 0);
  const command = mode === "soffice" || mode === "libreoffice";
  assert.deepEqual(command ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf"), sentinel);
  assert.deepEqual(command ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

for (const mode of modes) for (const alignment of ["center", "right"])
it(`combines ${alignment} alignment with paragraph indentation (${mode})`, async () => {
  const properties = `<w:jc w:val="${alignment}"/>`;
  const control = await convert(fixture(properties), mode);
  const indented = await convert(fixture(properties + '<w:ind w:left="720" w:firstLine="720"/>'), mode);
  for (const [character, indent] of [["T", 72], ["C", 36]] as const) {
    const before = control.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === character)!;
    const after = indented.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === character)!;
    assert.ok(Math.abs(after.matrix[4] - before.matrix[4] - (alignment === "center" ? indent / 2 : 0)) < 0.002);
    assert.equal(after.baselineY, before.baselineY);
  }
});

const style = (id: string, properties: string, base = "", defaultStyle = false) => `<w:style w:type="paragraph" w:styleId="${id}"${defaultStyle ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
const inheritedFixture = (styles: string, properties = "") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Target</w:t><w:br/><w:t>Continuation", properties)}<w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});
const baseIndent = style("Base", '<w:ind w:left="1440"/>');
for (const mode of modes) if (mode !== "libreoffice") for (const [name, styles, properties, first, continuation] of [
  ["default style", style("Normal", '<w:ind w:left="1440"/>', "", true), "", 72, 72],
  ["named style chain", baseIndent + style("Middle", "", "Base") + style("Child", "", "Middle"), '<w:pStyle w:val="Child"/>', 72, 72],
  ["document defaults", '<w:docDefaults><w:pPrDefault><w:pPr><w:ind w:left="1440"/></w:pPr></w:pPrDefault></w:docDefaults>', "", 72, 72],
  ["first line", baseIndent + style("Child", '<w:ind w:firstLine="360"/>', "Base"), '<w:pStyle w:val="Child"/>', 90, 72],
  ["hanging", baseIndent + style("Child", '<w:ind w:hanging="360"/>', "Base"), '<w:pStyle w:val="Child"/>', 54, 72],
  ["partial direct override", baseIndent, '<w:pStyle w:val="Base"/><w:ind w:firstLine="360"/>', 90, 72],
  ["direct left zero", baseIndent, '<w:pStyle w:val="Base"/><w:ind w:left="0"/>', 0, 0],
  ["direct first line zero", style("Base", '<w:ind w:left="1440" w:firstLine="360"/>'), '<w:pStyle w:val="Base"/><w:ind w:firstLine="0"/>', 72, 72],
  ["direct hanging zero", style("Base", '<w:ind w:left="1440" w:hanging="360"/>'), '<w:pStyle w:val="Base"/><w:ind w:hanging="0"/>', 72, 72],
  ["direct indent replaces inherited value", baseIndent, '<w:pStyle w:val="Base"/><w:ind w:left="720"/>', 36, 36],
  ["child zero", baseIndent + style("Child", '<w:ind w:left="0"/>', "Base"), '<w:pStyle w:val="Child"/>', 0, 0]
] as const) it(`inherits DOCX paragraph indentation with ${name} (${mode})`, async () => {
  const input = inheritedFixture(styles, properties), pdf = await convert(input, mode);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "TargetContinuation");
  assert.equal(glyphs.find(g => g.unicode === "T")!.matrix[4], 90.1 + first);
  assert.equal(glyphs.find(g => g.unicode === "C")!.matrix[4], 90.1 + continuation);
});

for (const mode of modes) it(`applies the one-inch Normal style indent in a real DOCX (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/style-indent.docx", import.meta.url)));
  const pdf = await convert(input, mode), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Formatting marker");
  assert.equal(glyphs[0]!.matrix[4], 162.1);
});

for (const failure of ["invalid inherited indent", "output limit", "cancel publication"] as const)
it(`preserves source and existing PDF with inherited indentation on ${failure}`, async () => {
  const input = inheritedFixture(style("Normal", `<w:ind w:left="${failure === "invalid inherited indent" ? "invalid" : "1440"}"/>`, "", true));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "invalid inherited indent") assert.equal((await run()).exitCode, 1);
    else await assert.rejects(run, failure === "output limit" ? /Output byte limit/ : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await backing.destroy(); }
});

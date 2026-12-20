import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, paragraphSize: number, {inlineSize = 12, family = "Arial", height = 792, styles = ""} = {}) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="${paragraphSize}pt"/></style:style><style:style style:name="T" style:family="text"><style:text-properties fo:font-family="${family}" fo:font-size="${inlineSize}pt" style:letter-kerning="false"/></style:style>${styles}</office:automatic-styles><office:body><office:text><text:p text:style-name="P"><text:span text:style-name="T">${body}</text:span></text:p><text:p text:style-name="P"><text:span text:style-name="T">After</text:span></text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), previous = encode("previous PDF");
  if (route === "sync") {
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    assert.deepEqual(files.get("/input.odt"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const) {
  // Six recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 controls.
  // Paragraph 12/24pt, terminal span Arial 12pt. No live oracle in tests.
  for (const paragraphSize of [12, 24]) for (const [name, body, afterY] of [
    ["plain", "Before", 97.05],
    ["terminal", "Before<text:line-break/>", 110.85],
    ["only", "<text:line-break/>", 110.85]
  ] as const) it(`${route} matches recorded ${paragraphSize}pt paragraph / 12pt ${name} break metrics`, async () => {
    const pdf = await convert(document(body, paragraphSize), route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), name === "only" ? "After" : "BeforeAfter");
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName.split("+").at(-1) === "LiberationSans"));
    assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    const after = glyphs.at(-5)!;
    assert.ok(Math.abs(after.matrix[4] - 72.1) < 0.0001);
    assert.ok(Math.abs(page.height - after.matrix[5] - afterY) < 0.0001, `${page.height - after.matrix[5]} != ${afterY}`);
  });

  // Layout controls use recorded Arial advances; these variants are not
  // additional independently recorded WASM samples.
  for (const [name, body, firstY, afterY] of [
    ["leading", "<text:line-break/>Before", 97.05, 110.85],
    ["middle", "Be<text:line-break/>fore", 83.25, 110.85],
    ["repeated terminal", "Before<text:line-break/><text:line-break/>", 83.25, 124.65],
    ["repeated only", "<text:line-break/><text:line-break/>", 124.65, 124.65]
  ] as const) it(`${route} preserves ${name} line count with a different paragraph font`, async () => {
    const pdf = await convert(document(body, 24), route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), name === "repeated only" ? "After" : "BeforeAfter");
    assert.ok(Math.abs(page.height - glyphs[0]!.matrix[5] - firstY) < 0.0001);
    assert.ok(Math.abs(page.height - glyphs.at(-5)!.matrix[5] - afterY) < 0.0001);
  });

  for (const [inlineSize, family] of [[18, "Arial"], [12, "Times New Roman"], [18, "Courier New"]] as const)
  it(`${route} selects the ending ${family} ${inlineSize}pt span rather than a fixed font`, async () => {
    const blank = await convert(document("Before<text:line-break/>", 24, {inlineSize, family}), route);
    const populated = await convert(document("Before<text:line-break/>X", 24, {inlineSize, family}), route);
    assert.equal(blank.pageCount, populated.pageCount);
    const glyphs = blank.getPage(0).evaluateDisplayList().glyphs, control = populated.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
    assert.equal(glyphs.at(-5)!.matrix[5], control.at(-5)!.matrix[5]);
    assert.equal(glyphs.at(-5)!.fontSize, inlineSize);
    assert.equal(glyphs.at(-5)!.fontName, control.at(-5)!.fontName);
  });

  it(`${route} retains the final nested break font after the span closes`, async () => {
    const options = {styles: '<style:style style:name="End" style:family="text"><style:text-properties fo:font-family="Courier New" fo:font-size="18pt" fo:font-weight="bold" fo:font-style="italic"/></style:style>'};
    const body = 'Before<text:span text:style-name="End"><text:line-break/>';
    const blank = await convert(document(body + "</text:span>", 24, options), route);
    const populated = await convert(document(body + "X</text:span>", 24, options), route);
    const glyphs = blank.getPage(0).evaluateDisplayList().glyphs, control = populated.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName.split("+").at(-1) === "LiberationSans"));
    assert.equal(glyphs[0]!.matrix[5], control[0]!.matrix[5]);
    assert.equal(glyphs.at(-5)!.matrix[5], control.at(-5)!.matrix[5]);
  });

  it(`${route} paginates a terminal blank line like a populated line with the same font`, async () => {
    const body = `Before${"<text:line-break/>".repeat(6)}`;
    const blank = await convert(document(body, 24, {height: 240}), route);
    const populated = await convert(document(body + "X", 24, {height: 240}), route);
    assert.equal(blank.pageCount, 2);
    assert.equal(blank.pageCount, populated.pageCount);
    assert.equal(blank.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before");
    const glyphs = blank.getPage(1).evaluateDisplayList().glyphs, control = populated.getPage(1).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "After");
    assert.equal(glyphs[0]!.matrix[5], control.at(-5)!.matrix[5]);
  });
}

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps terminal-break input and previous output intact on ${failure}`, async () => {
  const input = document("Before<text:line-break/><text:line-break/>", 24), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel terminal line conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("sync rejects an oversized terminal font without replacing the previous PDF", () => {
  const input = document('Before<text:span text:style-name="Huge"><text:line-break/></text:span>', 24, {
    styles: '<style:style style:name="Huge" style:family="text"><style:text-properties fo:font-size="1000pt"/></style:style>'
  }), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("taller than the text column"));
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});

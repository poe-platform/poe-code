import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml } from "@poe-code/office-xml";
import { docxCompatibilityTokens } from "./retained-docx-compatibility.js";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, createStoredZipArchive, type SofficeLimits } from "./index.js";

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const compatibility = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const choice = (requires: string, content: string) => `<mc:Choice Requires="${requires}">${content}</mc:Choice>`;
const alternate = (choices: string, fallback = p("Fallback")) => `<mc:AlternateContent>${choices}<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
const drawing = '<w:drawing><a:blip r:embed="image"/><wp:extent cx="254000" cy="254000"/></w:drawing>';
const document = (body: string, declarations = "") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${word}" xmlns:mc="${compatibility}" xmlns:future="urn:unsupported" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ${declarations}><w:body>${body}<w:sectPr><w:pgMar w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
  "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
  "word/media/image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
});

async function convert(input: Uint8Array, alias: "soffice" | "libreoffice", limits?: Partial<SofficeLimits>, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), original = new Uint8Array(input), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  let stderr = "";
  try {
    const result = await (alias === "soffice" ? createSofficeCommand(limits ? {limits} : {}) : createLibreofficeCommand(limits ? {limits} : {})).execute({
      command: alias, cwd: "/", env: {}, fs, signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    const output = await readFuseFile(fs, "/input.pdf");
    if (result.exitCode) assert.deepEqual(output, previous);
    return {output, exitCode: result.exitCode, stderr};
  } catch (error) {
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    throw error;
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  }
}

function textAndPlacement(output: Uint8Array, lines: string[], left = 54) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.extractText().trim(), lines.join("\n"));
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.join(""));
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, lines.length);
  let offset = 0, lastBaseline = Infinity;
  for (const line of lines) {
    const run = glyphs.slice(offset, offset + line.length); offset += line.length;
    assert.equal(run[0]!.matrix[4], left + 0.1);
    assert.ok(run[0]!.baselineY < lastBaseline);
    assert.ok(run.every(glyph => glyph.baselineY === run[0]!.baselineY));
    lastBaseline = run[0]!.baselineY;
  }
}

for (const alias of ["soffice", "libreoffice"] as const) {
  for (const fixture of ["original", "fallback-only", "distinct"]) it(`renders the Mammoth ${fixture} text box exactly once (${alias})`, async () => {
    const input = await readFile(new URL(`./fixtures/alternate-content/${fixture}.docx`, import.meta.url));
    const result = await convert(input, alias);
    assert.equal(result.exitCode, 0, result.stderr);
    textAndPlacement(result.output, [fixture === "distinct" ? "FALLBACK MARKER" : "Datum plane"], 72);
  });
  if (alias === "soffice") for (const [name, body, expected, declarations] of [
    ["unsupported namespace", alternate(choice("future", p("Wrong"))), ["Fallback"]],
    ["first supported choice", alternate(choice("future", p("Wrong")) + choice("w", p("First")) + choice("w", p("Second"))), ["First"]],
    ["all required namespaces", alternate(choice("w future", p("Wrong")) + choice("w a", p("Selected"))), ["Selected"]],
    ["namespace alias", alternate(choice("alias", p("Selected"))), ["Selected"], `xmlns:alias="${word}"`],
    ["choice-local alias", `<mc:AlternateContent><mc:Choice Requires="alias" xmlns:alias="${word}">${p("Selected")}</mc:Choice><mc:Fallback>${p("Wrong")}</mc:Fallback></mc:AlternateContent>`, ["Selected"]],
    ["rebound prefix", `<w:sdt xmlns:w="urn:unsupported">${alternate(choice("w", p("Wrong")))}</w:sdt>`, ["Fallback"]],
    ["Unicode compatibility alias", alternate(choice("w", p("Selected"))).replaceAll("mc:", "互換:"), ["Selected"], `xmlns:互換="${compatibility}"`],
    ["Unicode requirement alias", alternate(choice("文字", p("Selected"))), ["Selected"], `xmlns:文字="${word}"`],
    ["compatibility alias", alternate(choice("w", p("Selected"))).replaceAll("mc:", "compat:"), ["Selected"], `xmlns:compat="${compatibility}"`],
    ["nested fallback", alternate(choice("future", p("Wrong")), alternate(choice("w", p("Nested")))), ["Nested"]],
    ["nested alternatives", alternate(choice("w", alternate(choice("future", p("Wrong")), p("Nested")))), ["Nested"]],
    ["repeated genuine text", p("Repeat") + alternate(choice("w", p("Repeat"))) + p("Repeat"), ["Repeat", "Repeat", "Repeat"]],
    ["discarded nested blocks", alternate(choice("future", `<w:tbl><w:tr><w:tc>${p("Wrong")}</w:tc></w:tr></w:tbl>`)), ["Fallback"]],
    ["no fallback", `<mc:AlternateContent>${choice("future", p("Wrong"))}</mc:AlternateContent>${p("After")}`, ["After"]],
    ["whitespace-separated Requires", alternate(choice("  w&#x9;a&#xA;wp  ", p("Selected"))), ["Selected"]],
    ["decoded Requires", alternate(choice("&#x77;", p("Selected"))), ["Selected"]]
  ] as const) it(`selects ${name} (${alias})`, async () => {
    const result = await convert(document(body, declarations), alias);
    assert.equal(result.exitCode, 0, result.stderr);
    textAndPlacement(result.output, [...expected]);
  });
  it(`preserves image and text order without discarded images (${alias})`, async () => {
    const body = p("Before") + '<w:p><w:r>' + alternate(choice("future", drawing.replace('r:embed="image"', 'r:embed="missing"')), drawing) + '</w:r></w:p>' + p("After");
    const result = await convert(document(body), alias), control = await convert(document(p("Before") + `<w:p><w:r>${drawing}</w:r></w:p>` + p("After")), alias);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(control.exitCode, 0, control.stderr);
    const page = PdfDocument.load(result.output).getPage(0), expected = PdfDocument.load(control.output).getPage(0);
    assert.equal(page.extractText(), "Before\n\nAfter");
    assert.deepEqual(page.evaluateDisplayList(), expected.evaluateDisplayList());
    assert.deepEqual(page.renderToPng(), expected.renderToPng());
  });
  for (const requires of ["", "unbound", "w unbound", "w:bad", "1bad"]) it(`rejects invalid Requires ${JSON.stringify(requires)} atomically (${alias})`, async () => {
    const result = await convert(document(alternate(choice(requires, p("Wrong")))), alias);
    assert.equal(result.exitCode, 1, result.stderr);
  });
  for (const body of [
    '<mc:AlternateContent><mc:Choice>' + p("Wrong") + '</mc:Choice><mc:Fallback>' + p("Fallback") + '</mc:Fallback></mc:AlternateContent>',
    alternate(choice("w", p("Selected")) + choice("unbound", p("Wrong"))),
    '<mc:AlternateContent><mc:Fallback>' + p("Wrong") + '</mc:Fallback></mc:AlternateContent>',
    '<mc:AlternateContent>' + choice("w", p("Selected")) + '<mc:Fallback/><mc:Fallback/></mc:AlternateContent>'
  ]) it(`rejects malformed compatibility branches atomically (${alias}, ${body})`, async () => {
    assert.equal((await convert(document(body), alias)).exitCode, 1);
  });
  for (const limits of [{maxInputBytes: 8}, {maxOutputBytes: 8}]) it(`preserves conversion limits ${JSON.stringify(limits)} (${alias})`, async () => {
    await assert.rejects(convert(document(alternate(choice("w", p("Selected")))), alias, limits), RangeError);
  });
  it(`preserves the destination on cancellation (${alias})`, async () => {
    const controller = new AbortController(); controller.abort(new Error("cancel conversion"));
    await assert.rejects(convert(document(alternate(choice("w", p("Selected")))), alias, undefined, controller.signal));
  });
}

it("cancels while discarding an unselected subtree and cleans caller storage", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const context = {fs, cwd: "/", env: {}, signal: controller.signal};
  const storage = new PagedStorage(context);
  const body = `<w:document xmlns:w="${word}" xmlns:mc="${compatibility}" xmlns:future="urn:unsupported">${alternate(choice("future", p("Discard").repeat(10)))}</w:document>`;
  const xml = await openRetainedXml(toByteSource(body), {signal: controller.signal, workingStorage: {fs, directory: "/"}});
  let passes = 0, tokens = 0;
  const cancellable = {...xml, async *tokens() {
    passes++;
    for await (const token of xml.tokens()) {
      if (passes === 2 && ++tokens === 30) controller.abort(new Error("cancel discarded branch"));
      yield token;
    }
  }};
  try {
    await assert.rejects(async () => {
      for await (const token of docxCompatibilityTokens(cancellable, storage, context)) void token;
    });
    assert.equal(passes, 2); assert.equal(tokens, 30);
  } finally { await xml.close(); await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

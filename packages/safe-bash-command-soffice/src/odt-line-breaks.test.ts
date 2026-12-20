import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(body: string | Uint8Array) {
  const input = typeof body !== "string" ? body : createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="14pt" fo:color="#ff0000"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

it("keeps the supplied ODT explicit break within one paragraph", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-line-break.odt", import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "FirstSecond");
  assert.ok(glyphs[0]!.baselineY > glyphs[5]!.baselineY);
  assert.equal(glyphs[0]!.matrix[4], glyphs[5]!.matrix[4]);
});

for (const breaks of [0, 1, 2]) it(`preserves ${breaks} explicit breaks without paragraph spacing`, async () => {
  const glyphs = await convert(`<text:p>First${"<text:line-break/>".repeat(breaks)}Second</text:p>`);
  assert.equal(glyphs.map(g => g.unicode).join(""), "FirstSecond");
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[5]!.baselineY - breaks * 12.65) < 0.002);
  if (breaks) assert.equal(glyphs[0]!.matrix[4], glyphs[5]!.matrix[4]);
});

for (const breaks of [1, 2]) it(`preserves ${breaks} leading, trailing and break-only lines`, async () => {
  const control = await convert("<text:p>A</text:p><text:p>B</text:p>");
  const separator = "<text:line-break/>".repeat(breaks);
  const leading = await convert(`<text:p>  ${separator}A</text:p>`);
  const trailing = await convert(`<text:p>A${separator}  </text:p><text:p>B</text:p>`);
  const blank = await convert(`<text:p>${separator}</text:p><text:p>B</text:p>`);
  assert.ok(Math.abs(control[0]!.baselineY - leading[0]!.baselineY - breaks * 12.65) < 0.002);
  assert.ok(Math.abs(control[1]!.baselineY - trailing.at(-1)!.baselineY - breaks * 12.65) < 0.002);
  assert.ok(Math.abs(control[1]!.baselineY - blank[0]!.baselineY - breaks * 12.65) < 0.002);
});

it("preserves multibyte style offsets around a break inside a span", async () => {
  const glyphs = await convert('<text:p>  é<text:span text:style-name="Strong">A<text:line-break/>B</text:span>C  </text:p>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "éABC ");
  assert.deepEqual(glyphs.map(g => g.fontName), ["Helvetica", "Helvetica-Bold", "Helvetica-Bold", "Helvetica", "Helvetica"]);
  assert.deepEqual(glyphs.map(g => g.fontSize), [11, 14, 14, 11, 11]);
  assert.ok(glyphs.slice(1, 3).every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
  assert.equal(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
  assert.equal(glyphs[2]!.baselineY, glyphs[3]!.baselineY);
  assert.ok(glyphs[1]!.baselineY > glyphs[2]!.baselineY);
});

it("wraps surrounding text on both sides of an explicit line boundary", async () => {
  const before = "before ".repeat(35) + "End", after = "Start " + "after ".repeat(35);
  const glyphs = await convert(`<text:p>${before}<text:line-break/>${after}</text:p>`);
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), (before + after).split(" ").join(""));
  const end = glyphs.find(g => g.unicode === "E")!, start = glyphs.find(g => g.unicode === "S")!;
  assert.ok(Math.abs(end.baselineY - start.baselineY - 12.65) < 0.002);
  assert.equal(start.matrix[4], glyphs[0]!.matrix[4]);
  assert.ok(glyphs[0]!.baselineY > end.baselineY);
  assert.ok(start.baselineY > glyphs.at(-1)!.baselineY);
});

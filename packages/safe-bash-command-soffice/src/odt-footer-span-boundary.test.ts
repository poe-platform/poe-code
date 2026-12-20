import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import recorded from "./fixtures/odt-footer-span-boundary.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(name: string, text: string, boundary = "", family = "text") {
  const font = name.startsWith("Times") ? "Times New Roman" : name.startsWith("Courier") ? "Courier New" : "Arial";
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:master-page-name="Standard"><style:text-properties fo:font-family="Arial" fo:font-size="11pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">BODY marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Footer" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="${font}" fo:font-size="12pt" fo:font-weight="${name === "Arial-bold" ? "bold" : "normal"}" fo:font-style="${name === "Arial-italic" ? "italic" : "normal"}"/></style:style><style:style style:name="Boundary" style:family="${family}"><style:text-properties ${boundary}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="54pt" fo:margin-right="54pt" fo:margin-top="54pt" fo:margin-bottom="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"><style:footer><text:p text:style-name="Footer">${text}</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Nine compact recorded actual WASM controls. Decoration targets constrain glyphs
// only; their independent underline/strike geometry is outside this regression.
for (const sample of recorded.footers) it(`retains recorded footer span paint boundaries: ${sample.name}`, async () => {
  const split = ["Arial-split", "Arial-underline", "Arial-strike"].includes(sample.name);
  const decoration = sample.name === "Arial-underline" ? 'style:text-underline-style="solid"' : sample.name === "Arial-strike" ? 'style:text-line-through-style="solid"' : "";
  const display = await convert(document(sample.name, split ? 'FOOTER <text:span text:style-name="Boundary">marker</text:span>' : sample.text, decoration));
  if (decoration) {
    // Preserve the pre-change layout stroke, independently of the new glyph origin.
    assert.equal(display.paths.length, 1);
    const path = display.paths[0]!, y = sample.name === "Arial-underline" ? 55.6 : 60;
    assert.equal(path.strokeWidth, 0.6);
    assert.deepEqual(path.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, typeof value === "number" ? Math.round(value * 1000) / 1000 : value]))),
    [{kind: "move", x: 107.34, y}, {kind: "line", x: 144.672, y}]);
  }
  const footer = display.glyphs.filter(g => g.baselineY < 100), body = display.glyphs.filter(g => g.baselineY > 100);
  assert.equal(footer.map(g => g.unicode).join(""), sample.text);
  assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
  assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 11 && Math.abs(792 - g.baselineY - 64.3) < 0.001));
  assert.ok(Math.abs(body[0]!.matrix[4] - 54.1) < 0.001);
  for (const [i, glyph] of footer.entries()) {
    assert.equal(glyph.fontName, sample.font); assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(792 - glyph.baselineY - sample.baseline) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[i]!) < 0.001, `${sample.name} glyph ${i}: ${glyph.matrix[4]} != ${sample.x[i]}`);
  }
});

// Semantic variants of the recorded plain/resolved pair, not extra oracle runs.
for (const [name, text, properties, family, split] of [
  ["one multiword span", '<text:span text:style-name="Boundary">FOOTER marker</text:span>', "", "text", false],
  ["unnamed", "FOOTER <text:span>marker</text:span>", "", "text", false],
  ["unresolved", 'FOOTER <text:span text:style-name="Missing">marker</text:span>', "", "text", false],
  ["unnamed empty", "FOOTER <text:span/>marker", "", "text", false],
  ["unresolved empty", 'FOOTER <text:span text:style-name="Missing"/>marker', "", "text", false],
  ["wrong family", 'FOOTER <text:span text:style-name="Boundary">marker</text:span>', "", "paragraph", false],
  ["identical properties", 'FOOTER <text:span text:style-name="Boundary">marker</text:span>', 'fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" fo:font-style="normal"', "text", true],
  ["span exit", '<text:span text:style-name="Boundary">FOOTER </text:span>marker', "", "text", true],
  ["unnamed nested", 'FOOTER <text:span text:style-name="Boundary">mar<text:span>ker</text:span></text:span>', "", "text", true],
  ["unresolved nested", 'FOOTER <text:span text:style-name="Boundary">mar<text:span text:style-name="Missing">ker</text:span></text:span>', "", "text", true]
] as const) it(`distinguishes authored footer boundaries: ${name}`, async () => {
  const {glyphs} = await convert(document("Arial-normal", text, properties, family));
  const footer = glyphs.filter(g => g.baselineY < 100), expected = recorded.footers.find(sample => sample.name === (split ? "Arial-split" : "Arial-normal"))!;
  assert.equal(footer.map(g => g.unicode).join(""), expected.text);
  for (const [i, glyph] of footer.entries()) assert.ok(Math.abs(glyph.matrix[4] - expected.x[i]!) < 0.001, `${name} glyph ${i}: ${glyph.matrix[4]} != ${expected.x[i]}`);
});

for (const failure of ["input", "output", "cancel", "page bounds"] as const) it(`keeps resolved footer spans atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const text = failure === "page bounds" ? '<text:span text:style-name="Boundary">FOOTER marker </text:span>'.repeat(1000) : 'FOOTER <text:span text:style-name="Boundary">marker</text:span>';
  const input = document("Arial-normal", text), previous = encode("previous PDF"), reason = new Error("cancel footer span conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    let diagnostic = "";
    const operation = (async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}}))();
    if (failure === "page bounds") {
      assert.equal((await operation).exitCode, 1);
      assert.ok(diagnostic.includes("does not fit"), diagnostic);
    } else await assert.rejects(operation, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});


it("preserves footer wrapping and integer advances across resolved spans", async () => {
  const plain = await convert(document("Arial-normal", "FOOTER marker ".repeat(20)));
  const split = await convert(document("Arial-normal", 'FOOTER <text:span text:style-name="Boundary">marker</text:span> '.repeat(20)));
  const layout = (display: typeof plain) => display.glyphs.map(glyph => [glyph.unicode, glyph.baselineY, glyph.fontName, glyph.fontSize, Math.round(glyph.advanceWidth * 1000)]);
  assert.deepEqual(layout(split), layout(plain));
});

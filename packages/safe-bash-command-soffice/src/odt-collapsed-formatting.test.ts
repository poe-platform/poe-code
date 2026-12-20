import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
const content = (body: string) => encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" style:letter-kerning="false"/></style:style><style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p></office:text></office:body></office:document-content>`);
const document = (body: string) => createStoredZipArchive({"content.xml": content(body), "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)});
async function convert(body: string, route: "sync" | "command") {
  const input = document(body), original = input.slice(), args = ["--convert-to", "pdf", "/input.odt"];
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded actual Matbee 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: discarded/empty spans use
// baseline 83.25; visible 24pt After uses 94.55. The separate 0.048pt
// empty-span X boundary is deliberately not folded into a position tolerance.
for (const route of ["sync", "command"] as const) for (const sample of [
  {name: "discarded large span", body: 'Before <text:span text:style-name="Large"> </text:span>After', y: 83.25},
  {name: "discarded same-size span", body: 'Before <text:span> </text:span>After', y: 83.25},
  {name: "empty large span", body: 'Before <text:span text:style-name="Large"/>After', y: 83.25},
  {name: "visible large text", body: 'Before <text:span text:style-name="Large"> After</text:span>', y: 94.55, largeAfter: true},
  {name: "discarded leading large span", body: '<text:span text:style-name="Large">  </text:span>Before After', y: 83.25},
]) it(`ODT ${route} measures effective formatting for ${sample.name}`, async () => {
  const pdf = await convert(sample.body, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before After");
  for (const [index, glyph] of glyphs.entries()) {
    const large = sample.largeAfter && index >= 7;
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001, `${sample.name}: ${page.height - glyph.baselineY}`);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, large ? 24 : 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: large ? 1 : 0});
  }
});

for (const route of ["sync", "command"] as const) for (const terminal of [false, true])
it(`ODT ${route} retains counted 24pt space height (terminal=${terminal})`, async () => {
  const body = `Before<text:span text:style-name="Large"><text:s/></text:span>${terminal ? "" : "After"}`;
  const pdf = await convert(body, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), terminal ? "Before " : "Before After");
  assert.ok(glyphs.every(g => Math.abs(page.height - g.baselineY - 94.55) < 0.0001));
  assert.equal(glyphs[6]!.fontSize, 24); assert.deepEqual(glyphs[6]!.color, {r: 0, g: 0, b: 1});
});

it("keeps effective offsets through nested collapsed runs and Unicode", () => {
  const source = content('  éBefore <text:span text:style-name="Large"> <text:span> \t\n </text:span>After</text:span> fin  '), original = source.slice();
  const [block] = odtPdfBlocks(source, new Map());
  assert.equal(block!.text, "éBefore After fin ");
  const large = block!.styles!.filter(style => style.size === 24 && style.end > style.start);
  assert.deepEqual(large.map(style => [style.start, style.end, block!.text!.slice(style.start, style.end)]), [[8, 13, "After"]]);
  assert.deepEqual(source, original);
});

it("does not retain font ranges for a long discarded ordinary whitespace run", () => {
  const source = content(`éBefore <text:span text:style-name="Large">${" \t\n".repeat(32769)}<text:span> </text:span></text:span>After`);
  const [block] = odtPdfBlocks(source, new Map());
  assert.equal(block!.text, "éBefore After");
  assert.deepEqual(block!.styles!.map(style => [style.start, style.end, style.size]), [[0, 8, 12], [8, 13, 12]]);
});

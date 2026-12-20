import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const reduced = "four five six seven eight nine ten. One two three four five six seven eight nine ten.";
const full = Array(5).fill("One two three four five six seven eight nine ten.").join(" ");
function document(body: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="P" style:family="paragraph" style:master-page-name="Standard"><style:paragraph-properties fo:margin-right="1in"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(body: string) {
  const fs = createMemoryFuseFileSystem(), input = document(body);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Actual Matbee LibreOffice WASM 2.7.2, LibreOfficeDev 24.8.8.0.0.
// Letter/54pt margins, Arial 12pt, paragraph right margin 72pt: 432pt available.
// The recorded raw/counted terminal blank is absent only when it overflows.
const reducedOrigins = [
  54.1, 57.424, 64.096, 70.768, 74.764, 78.088, 81.412, 84.076, 90.076, 96.748,
  100.072, 106.072, 108.736, 114.736, 118.06, 124.06, 130.732, 136.732, 143.404, 150.076,
  153.4, 160.072, 162.736, 169.408, 176.08, 179.404, 182.728, 189.4, 192.064, 198.736,
  205.408, 208.732, 212.056, 218.728, 225.4, 228.724, 232.048, 241.372, 248.044, 254.716,
  258.04, 261.364, 270.028, 276.7, 280.024, 283.348, 290.02, 294.016, 300.688, 307.36,
  310.684, 314.008, 320.68, 327.352, 331.348, 334.672, 337.996, 340.66, 346.66, 353.332,
  356.656, 362.656, 365.32, 371.32, 374.644, 380.644, 387.316, 393.316, 399.988, 406.66,
  409.984, 416.656, 419.32, 425.992, 432.664, 435.988, 439.312, 445.984, 448.648, 455.32,
  461.992, 465.316, 468.64, 475.312, 481.984
];
const fullLines = [
  "One two three four five six seven eight nine ten. One two three four five six seven",
  "eight nine ten. One two three four five six seven eight nine ten. One two three ",
  reduced
];
for (const [name, body, expected] of [
  ["full raw", full + " ", fullLines],
  ["full none", full, fullLines],
  ["reduced raw", reduced + " ", [reduced]],
  ["reduced counted", reduced + "<text:s/>", [reduced]],
  ["reduced none", reduced, [reduced]],
  ["short raw", "Before After ", ["Before After "]],
  ["short none", "Before After", ["Before After"]]
] as const) {
  it(`matches recorded terminal-space fitting: ${name}`, async () => {
    const glyphs = await convert(body);
    const lines = new Map<number, string>();
    for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    assert.deepEqual([...lines.values()], expected);
    [...lines.keys()].forEach((baseline, index) => assert.ok(Math.abs(baseline - (726.75 - index * 13.8)) < 0.001));
    for (const baseline of lines.keys()) assert.ok(Math.abs(glyphs.find(g => g.baselineY === baseline)!.bbox[0] - 54.1) < 0.001);
    if (name.startsWith("reduced")) {
      assert.equal(glyphs.length, reducedOrigins.length);
      glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.bbox[0] - reducedOrigins[index]!) < 0.002));
      const withoutSpace = await convert(reduced);
      assert.deepEqual(glyphs, withoutSpace, "terminal blank fitting must preserve every visible glyph and its width");
    }
  });
}

it("still wraps a genuinely overflowing final word and retains its fitting space", async () => {
  const glyphs = await convert(reduced + "extra ");
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.equal(lines.size, 2);
  assert.equal([...lines.values()][1], "ten.extra ");
  assert.equal([...lines.values()].join(""), reduced + "extra ");
});

it("keeps explicit breaks and internal counted spaces", async () => {
  const glyphs = await convert('Before<text:s text:c="3"/>After<text:line-break/>Next ');
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], ["Before   After", "Next "]);
});

it("keeps a full-width single final word when its blank suffix would split the token", async () => {
  const text = "W".repeat(38);
  const original = await convert(text);
  assert.equal(new Set(original.map(g => g.baselineY)).size, 1);
  assert.deepEqual(await convert(text + " "), original);
});

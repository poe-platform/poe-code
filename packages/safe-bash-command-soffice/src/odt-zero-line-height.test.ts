import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, route: "command" | "sync", diagnostic = "") {
  const original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, diagnostic ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const output = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    if (diagnostic) {
      assert.ok(("stderr" in result ? result.stderr : stderr).includes(diagnostic), "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(output, previous);
      return;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0);
  } finally {await fs.destroy();}
}

// Actual LibreOfficeDev 24.8.8.0.0 WASM, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: zero and 100% reference pages
// are pixel-identical at 144/288/576 DPI. Recorded top-down baselines and
// wrapping below come from those pages; no reference converter runs here.
for (const route of ["command", "sync"] as const)
for (const [family, font, baselines, lines] of [
  ["Arial", "LiberationSans", [70.9, 91.6, 112.3], Array.from({length: 3}, () => "One two three four five six seven eight nine ten.")],
  ["Times-New-Roman", "LiberationSerif", [70.8, 91.5, 112.2], [
    "One two three four five six seven eight nine ten. One",
    "two three four five six seven eight nine ten. One two",
    "three four five six seven eight nine ten."
  ]]
] as const) it(`imports explicit ODT zero percentage as 100% for ${family} (${route})`, async () => {
  const pages = [];
  for (const height of [0, 100]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-zero-line-height/${family}-${height}.odt`, import.meta.url)));
    const page = (await convert(input, route))!;
    assert.deepEqual([page.width, page.height], [612, 792]);
    const display = page.evaluateDisplayList();
    assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
    const ys = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
    assert.equal(ys.length, baselines.length);
    for (const [index, expected] of baselines.entries()) {
      const glyphs = display.glyphs.filter(glyph => glyph.baselineY === ys[index]);
      assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), lines[index]);
      assert.ok(Math.abs(page.height - ys[index]! - expected) < 0.001);
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
    }
    assert.ok(display.glyphs.every(glyph => glyph.fontSize === 18 && glyph.fontName.split("+").at(-1) === font));
    pages.push(display.glyphs);
  }
  assert.deepEqual(pages[0], pages[1]);
});

// XMLLineHeightHdl parses decimal percentages before Writer maps zero to normal.
// Exercise other decimal spellings without changing the recorded fixture settings.
for (const route of ["command", "sync"] as const)
it(`imports decimal zero spellings as normal ODT spacing (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-zero-line-height/Arial-0.odt", import.meta.url)));
  const expected = (await convert(input, route))!.evaluateDisplayList();
  const entries = readZipArchiveEntries(input), content = new TextDecoder().decode(entries.get("content.xml"));
  assert.ok(content.includes('fo:line-height="0%"'));
  for (const height of ["000.000%", ".0%", "0.%", "-0%", "-00.0%"]) {
    entries.set("content.xml", encode(content.replace('fo:line-height="0%"', `fo:line-height="${height}"`)));
    const actual = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
    assert.deepEqual(actual.evaluateDisplayList(), expected, height);
  }
});

for (const route of ["command", "sync"] as const)
for (const height of ["0pt", "0in", "+0%", "-100%", "-18pt", "-0.01%", "-0.5%", "+0.4%", "1e-1%", "%", " %", ".%", "0..0%", "0x0%", "0e0%", "1e-400%", "NaN%", "Infinity%", "1000000000%"])
it(`preserves ODT line-height validation for ${height} (${route})`, async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:line-height="${height}"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">A</text:p></office:text></office:body></office:document-content>`)});
  await convert(input, route, "Invalid ODT line height");
});

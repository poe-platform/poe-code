import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file", extension = "odp") {
  const fs = createMemoryFuseFileSystem();
  try {
    const source = `input.${extension}`;
    await writeFuseFile(fs, `/${source}`, input);
    const args = ["--headless", "--convert-to", "pdf", `/${source}`];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/${source}`), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source, "input.pdf"].sort());
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// First body glyph positions recorded from LibreOffice WASM 24.8.8.0.0,
// @matbee/libreoffice-converter 2.7.2. Font rounding is below 0.08pt.
for (const route of ["command", "file"] as const) for (const [percent, start, alphaX, betaX] of [
  [50, 1, 115.087, 115.087], [50, 10, 122.088, 120.756], [50, 100, 132.094, 132.094],
  [60, 1, 115.087, 115.087], [60, 10, 127.077, 125.490], [60, 100, 139.096, 139.096],
  [75, 1, 119.565, 119.565], [75, 10, 134.589, 132.576], [75, 100, 149.613, 149.613],
  [100, 1, 127.077, 127.077], [100, 10, 147.090, 144.425], [100, 100, 167.131, 167.131]
] as const) it(`places body text after the ${percent}% label starting at ${start} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-marker-gap/odp-marker-gap-36-${percent}-${start}.odp`, import.meta.url)));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${start}.Alpha${start + 1}.Beta`);
  const bodies = glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "B");
  for (const [index, glyph] of bodies.entries()) {
    const expected = [alphaX, betaX][index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected) < 0.08, `body ${index}: expected x=${expected}, got ${glyph.matrix[4]}`);
    assert.ok(Math.abs(540 - glyph.matrix[5] - [108.170, 148.479][index]!) < 0.2);
  }
  for (const glyph of glyphs) assert.ok(Math.abs(glyph.fontSize - ("0123456789.".includes(glyph.unicode) ? 36 * percent / 100 : 36)) < 0.05);
  for (const baseline of new Set(glyphs.map(glyph => glyph.baselineY)))
    assert.ok(Math.abs(glyphs.find(glyph => glyph.baselineY === baseline)!.matrix[4] - 97.087) < 0.01);
});

function document(body: string, width: number, presentation = true, followedBy = "listtab") {
  const ns = 'xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg"';
  const list = `<text:list text:style-name="L"><text:list-item><text:p text:style-name="P">${body}</text:p></text:list-item></text:list>`;
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="100pt"/></style:tab-stops></style:paragraph-properties><style:text-properties fo:font-size="20pt" fo:font-family="Arial"/></style:style><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="." text:start-value="100"><style:list-level-properties><style:list-level-label-alignment fo:margin-left="${30 + width}pt" fo:text-indent="-${width}pt" text:list-tab-stop-position="${30 + width}pt" text:label-followed-by="${followedBy}"/></style:list-level-properties><style:text-properties fo:font-size="100%"/></text:list-level-style-number></text:list-style></office:automatic-styles><office:body>${presentation ? `<office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="72pt" svg:width="230pt" svg:height="300pt"><draw:text-box>${list}</draw:text-box></draw:frame></draw:page></office:presentation>` : `<office:text>${list}</office:text>`}</office:body></office:document-content>`)});
}

it("keeps exact-fit labels on the reserved edge and body tabs on their authored stop", async () => {
  // Helvetica 100. at 20pt is exactly 38.92pt wide.
  const glyphs = await convert(document('A<text:tab/>B', 38.92), "command");
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "100.AB");
  assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "A")!.matrix[4] - 148.007) < 0.01);
  assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "B")!.matrix[4] - 179.087) < 0.01);
});

it("preserves a leading authored tab when the label has no generated separator", async () => {
  const glyphs = await convert(document('<text:tab/>A', 18, true, "nothing"), "command");
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "100.A");
  assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "A")!.matrix[4] - 179.087) < 0.01);
});

it("wraps over-width labels at the authored body inset", async () => {
  const glyphs = await convert(document("Alpha Beta Gamma Delta Epsilon Zeta", 18), "command");
  assert.equal(glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), "100.AlphaBetaGammaDeltaEpsilonZeta");
  assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "A")!.matrix[4] - 148.007) < 0.01);
  const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
  assert.ok(baselines.length > 1);
  for (const baseline of baselines.slice(1)) assert.ok(Math.abs(glyphs.find(glyph => glyph.baselineY === baseline)!.matrix[4] - 127.087) < 0.01);
});

it("keeps Writer over-width labels using ordinary next-tab semantics", async () => {
  const glyphs = await convert(document("Alpha", 18, false), "command", "odt");
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "100.Alpha");
  assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "A")!.matrix[4] - 154) < 0.01);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const [name, start] of [["numbered", 1], ["numbered5", 5]] as const) {
  it(`retains searchable slide labels starting at ${start} and the recorded list indentation`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-numbered-list/odp-structure-${name}.odp`, import.meta.url))));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${start}.Alpha${start + 1}.Beta`);
    // Recorded LibreOffice WASM positions: frame inset + 18pt label / 36pt body.
    for (const character of [String(start), String(start + 1)])
      assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === character)!.matrix[4] - 97.087) < 0.01);
    for (const character of ["A", "B"])
      assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === character)!.matrix[4] - 115.087) < 0.01);
  });
}

it("restarts independent slide lists and labels multiline items only once while leaving plain paragraphs alone", async () => {
  const frame = (x: number, body: string) => `<draw:frame svg:x="${x}pt" svg:y="72pt" svg:width="180pt" svg:height="400pt"><draw:text-box>${body}</draw:text-box></draw:frame>`;
  const list = (body: string) => `<text:list text:style-name="L">${body}</text:list>`;
  const item = (body: string) => `<text:list-item>${body}</text:list-item>`;
  const pdf = await convert(createStoredZipArchive({"content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="." text:start-value="3"><style:list-level-properties text:space-before="18pt" text:min-label-width="18pt"/></text:list-level-style-number></text:list-style></office:automatic-styles><office:body><office:presentation><draw:page>${frame(72,
      '<text:p>Plain</text:p>' + list(item('<text:p>Alpha<text:line-break/>Beta</text:p><text:p>Extra</text:p>') + item('<text:p>Gamma</text:p>')) +
      list(item('<text:p>Delta</text:p>')) + '<text:p>End</text:p>')}${frame(300, list(item(`<text:p>${"Word ".repeat(8)}Tail</text:p>`)))}</draw:page></office:presentation></office:body></office:document-content>`
  )}));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), `Plain3.AlphaBetaExtra4.Gamma3.DeltaEnd3.${"Word".repeat(8)}Tail`);
  for (const character of ["A", "B", "G", "D"])
    assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === character)!.matrix[4] - 115.087) < 0.01);
  const e = glyphs.filter(glyph => glyph.unicode === "E");
  assert.ok(Math.abs(e[0]!.matrix[4] - 115.087) < 0.01, "extra paragraph keeps the item indent");
  assert.ok(Math.abs(e[1]!.matrix[4] - 79.087) < 0.01, "plain paragraph after a list has no indent");
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - 79.087) < 0.01);
  const words = glyphs.filter(glyph => glyph.unicode === "W");
  assert.ok(new Set(words.map(glyph => glyph.baselineY)).size > 1, "long item wraps inside its frame");
  for (const baseline of new Set(words.map(glyph => glyph.baselineY)))
    assert.ok(Math.abs(words.find(glyph => glyph.baselineY === baseline)!.matrix[4] - 343.087) < 0.01);
});

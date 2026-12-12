import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const style = (name: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph" ${parent ? `style:parent-style-name="${parent}"` : ""}><style:paragraph-properties ${properties}/></style:style>`;
for (const [name, styles, automatic, first, second, gap] of [
  ["default", "", "", "", "", 0],
  ["explicit zero", "", style("P", 'fo:margin-top="0pt" fo:margin-bottom="0pt"'), "P", "P", 0],
  ["bottom", "", style("P", 'fo:margin-bottom="12pt"'), "P", "", 12],
  ["top", "", style("P", 'fo:margin-top="18pt"'), "", "P", 18],
  ["add adjacent margins", style("A", 'fo:margin-bottom="12pt"') + style("B", 'fo:margin-top="18pt"'), "", "A", "B", 30],
  ["inherited", style("Base", 'fo:margin-top="6pt" fo:margin-bottom="12pt"'), style("Child", 'fo:margin-top="18pt"', "Base"), "Child", "Child", 30],
  ["zero overrides parent", style("Base", 'fo:margin-bottom="12pt"'), style("Child", 'fo:margin-bottom="0pt"', "Base"), "Child", "", 0],
  ["default style", '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-top="6pt" fo:margin-bottom="12pt"/></style:default-style>', "", "", "", 18],
  ["length units", "", style("P", 'fo:margin-bottom="0.5in"'), "P", "", 36]
] as const) it(`preserves ODT paragraph spacing: ${name}`, async () => {
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles>${styles}</office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text><text:p text:style-name="${first}">A<text:line-break/>B</text:p><text:p text:style-name="${second}">C</text:p></office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
    assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - 12.65) < 0.002);
    const advance = glyphs[1]!.baselineY - glyphs[2]!.baselineY;
    assert.ok(Math.abs(advance - 12.65 - gap) < 0.002, `paragraph advance ${advance}, expected ${12.65 + gap}`);
  } finally {await fs.destroy();}
});

for (const [name, expected] of [["odt-two-paragraphs", 12.65], ["odt-spacing-zero", 12.65], ["odt-spacing-after12", 24.65]] as const) it(`matches supplied WASM baseline advance: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const baselines = [...new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY))];
    assert.equal(baselines.length, 2);
    assert.ok(Math.abs(baselines[0]! - baselines[1]! - expected) < 0.002);
  } finally {await fs.destroy();}
});

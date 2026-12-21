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
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// baselines measured from the top of the supplied 792pt page.
for (const [name, expected] of [
  ["plain", [65.25, 79.05, 92.85]],
  ["line24", [73.2, 97.2, 113.25]],
  ["line200", [65.25, 92.85, 120.45]]
] as const) it(`matches ODT line-height WASM baselines including the following paragraph: ${name}`, async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-line-height/${name}.odt`, import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBetaAfter");
  assert.ok(glyphs.every(g => g.fontSize === 12));
  const baselines = [...new Set(glyphs.map(g => 792 - g.baselineY))];
  assert.equal(baselines.length, expected.length);
  baselines.forEach((y, index) => assert.ok(Math.abs(y - expected[index]!) < 0.002,
    `baseline ${index}: ${y}, expected ${expected[index]}`));
});

const encode = (value: string) => new TextEncoder().encode(value);
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
const paragraph = (name: string) => `<text:p text:style-name="${name}">A<text:line-break/>B</text:p>`;
function document(styles: string, automatic: string, body: string, family = "Arial", size = 12) {
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt"/></style:default-style>${styles}</office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  });
}

for (const [height, expected] of [["24pt", 24], ["0.3333333333in", 24], ["200%", 27.6]] as const) {
  it(`inherits ${height} through named and automatic styles and cached parents`, async () => {
    const styles = style("Base", `fo:line-height="${height}"`);
    const automatic = style("Child", 'fo:margin-top="0pt" fo:margin-bottom="0pt"', "Base") + style("Grandchild", "", "Child");
    const glyphs = await convert(document(styles, automatic, paragraph("Base") + paragraph("Child") + paragraph("Grandchild") + paragraph("Child")));
    assert.equal(glyphs.map(g => g.unicode).join(""), "AB".repeat(4));
    glyphs.slice(1).forEach((g, index) => assert.ok(Math.abs(glyphs[index]!.baselineY - g.baselineY - expected) < 0.002));
  });
  for (const reset of ["normal", "0%"]) it(`${reset} resets inherited ${height} for repeated paragraphs`, async () => {
    const glyphs = await convert(document(style("Base", `fo:line-height="${height}"`), style("Normal", `fo:line-height="${reset}"`, "Base"), paragraph("Normal").repeat(3)));
    assert.equal(glyphs.map(g => g.unicode).join(""), "AB".repeat(3));
    glyphs.slice(1).forEach((g, index) => assert.ok(Math.abs(glyphs[index]!.baselineY - g.baselineY - 13.8) < 0.002));
  });
}

for (const height of ["200%", "0%"]) it(`inherits default paragraph ${height} line height and allows a normal reset`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:paragraph-properties fo:line-height="${height}"/></style:default-style>`;
  const glyphs = await convert(document(defaults, style("Normal", 'fo:line-height="normal"'), paragraph("") + paragraph("Normal") + paragraph("")));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABABAB");
  const inherited = height === "200%" ? 27.6 : 13.8;
  const expected = [inherited, inherited, 13.8, 13.8, inherited];
  glyphs.slice(1).forEach((g, index) => assert.ok(Math.abs(glyphs[index]!.baselineY - g.baselineY - expected[index]!) < 0.002));
});

for (const [family, size, natural] of [["Arial", 11, 12.65], ["Arial", 24, 27.6], ["Courier New", 24, 27.2]] as const)
for (const [height, percent] of [["1%", 50], ["49%", 50], ["50%", 50], ["51%", 51], ["200%", 200], ["101%", 101], ["150%", 150]] as const)
it(`scales actual ${family} ${size}pt font metrics by ${height}`, async () => {
  const glyphs = await convert(document("", style("P", `fo:line-height="${height}"`), paragraph("P"), family, size));
  assert.equal(glyphs.map(g => g.unicode).join(""), "AB");
  assert.ok(glyphs.every(g => g.fontSize === size));
  const expected = natural + Math.trunc(Math.round(natural * 20) * (percent - 100) / 100) / 20;
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - expected) < 0.002);
});

for (const height of ["24pt", "200%", "0%", "0.0%", "00%", "0.49%", "0.5%", "50.5%"])
for (const failure of ["output limit", "cancellation", "publication cancellation"] as const)
it(`preserves source and existing output on ${failure} with ${height} line height`, async () => {
  const input = document("", style("P", `fo:line-height="${height}"`), paragraph("P"));
  const previous = Uint8Array.of(1, 2, 3), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "publication cancellation") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

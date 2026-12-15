import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style><style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="8pt"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
}
it("preserves the attached automatic paragraph style's 24pt size", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-size.odt", import.meta.url))));
  assert.equal(pdf.extractText().trim(), "ODT marker");
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(g => g.fontSize === 24));
});
it("preserves nested span sizes and resets to paragraph and ordinary defaults", async () => {
  const pdf = await convert(document('<text:p text:style-name="Large">A<text:span text:style-name="Small">é&amp;<text:span>B</text:span>C</text:span>D</text:p><text:p>Default</text:p>'));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Aé&BCDDefault");
  assert.deepEqual(glyphs.map(g => g.fontSize), [24, 8, 8, 8, 8, 24, ...Array<number>(7).fill(11)]);
});
it("wraps 24pt paragraphs at measured widths and uses their line height", async () => {
  const pdf = await convert(document(`<text:p text:style-name="Large">${Array<string>(30).fill("WW").join(" ")}</text:p><text:p>Next</text:p>`));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) { if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []); lines.get(glyph.baselineY)!.push(glyph); }
  const rows = [...lines.values()];
  assert.equal(rows[0]!.map(g => g.unicode).join(""), Array<string>(9).fill("WW").join(" ") + " ");
  assert.ok(glyphs.every(g => g.bbox[2] <= 558.002));
  const baselines = [...lines.keys()];
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - 27.6) < 0.002);
  assert.ok(rows.at(-1)!.every(g => g.fontSize === 11));
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves sized ODT source and existing output on ${failure}`, async () => {
  const input = document('<text:p text:style-name="Large">Marker</text:p>'), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
it("wraps mixed sizes without overlapping the next line", async () => {
  const pdf = await convert(document(`<text:p text:style-name="Large">${Array<string>(9).fill("WW").join(" ")}<text:span text:style-name="Small"> tail</text:span> WW</text:p><text:p>Next</text:p>`));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const first = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY);
  assert.equal(first.map(g => g.unicode).join(""), Array<string>(9).fill("WW").join(" ") + " tail ");
  assert.ok(first.slice(-5, -1).every(g => g.fontSize === 8));
  const wrapped = glyphs[first.length]!;
  assert.equal(wrapped.fontSize, 24);
  assert.ok(Math.abs(glyphs[0]!.baselineY - wrapped.baselineY - 27.6) < 0.002);
});
it("resolves named parent sizes from styles.xml and paragraph defaults", async () => {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Child">Large</text:p><text:p>Default</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="10pt"/></style:default-style><style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style></office:styles></office:document-styles>`)
  });
  const glyphs = (await convert(input)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => g.fontSize), [...Array<number>(5).fill(24), ...Array<number>(7).fill(10)]);
});

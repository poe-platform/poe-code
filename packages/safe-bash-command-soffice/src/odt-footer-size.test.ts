import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), new Uint8Array(input));
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
}
for (const [name, size] of [["arial11", 11], ["size24", 24]] as const) it(`preserves attached ODT footer ${size}pt and body 11pt`, async () => {
  const glyphs = await convert(await readFile(new URL(`./fixtures/odt-footer-${name}.odt`, import.meta.url)));
  const footer = glyphs.filter(g => g.baselineY < 100), body = glyphs.filter(g => g.baselineY >= 100);
  assert.ok(footer.length && body.length);
  assert.ok(footer.every(g => g.fontSize === size));
  assert.ok(body.every(g => g.fontSize === 11));
});
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Large"/><style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="11pt"/></style:style></office:styles><office:master-styles><style:master-page style:name="Default"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}
it("resolves inherited footer sizes and nested span overrides without leaking to body or later paragraphs", async () => {
  const glyphs = await convert(document('<text:p text:style-name="Child">A<text:span text:style-name="Small">B<text:span>C</text:span>D</text:span>E</text:p><text:p>F</text:p>'));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFBody");
  assert.deepEqual(glyphs.map(g => g.fontSize), [24, 11, 11, 11, 24, 12, 11, 11, 11, 11]);
  const footer = glyphs.slice(0, 6);
  assert.ok(footer.slice(0, 5).every(g => g.baselineY === footer[0]!.baselineY));
  for (let i = 1; i < 5; i++) assert.ok(footer[i]!.bbox[0] >= footer[i - 1]!.bbox[2] - 0.01);
  // Embedded font boxes include unused ascender/descender space; compare the A/F ink.
  const inkY = (glyph: typeof footer[number]) => glyph.outline!.segments.flatMap(segment => "y" in segment ? [segment.y] : []);
  assert.ok(Math.max(...inkY(footer[5]!)) < Math.min(...inkY(footer[0]!)), "paragraph glyph outlines do not overlap");
});
it("wraps large footer text at measured widths and reserves line height", async () => {
  const glyphs = (await convert(document(`<text:p text:style-name="Child">${Array<string>(20).fill("WW").join(" ")}</text:p>`))).slice(0, -4);
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.ok(baselines.length >= 3);
  assert.ok(glyphs.every(g => g.fontSize === 24 && g.bbox[2] <= 558.002));
  assert.ok(baselines[0]! - baselines[1]! >= 27.6 - 0.002);
});

it("preserves sized footer source and existing output on cancellation and output limits", async () => {
  for (const failure of ["cancel", "output"] as const) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document('<text:p text:style-name="Child">Footer</text:p>'), previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  }
});

for (const [name, size] of [["family-only", 12], ["arial12", 12], ["default-arial", 18]] as const) it(`renders the supplied ODT footer ${name} at ${size}pt`, async () => {
  const glyphs = await convert(await readFile(new URL(`./fixtures/odt-footer-default-size/odt-footer-${name}.odt`, import.meta.url)));
  const footer = glyphs.filter(g => g.baselineY < 100);
  assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
  assert.ok(footer.every(g => g.fontSize === size));
});
it("restores the Writer fallback around authored and nested footer span sizes", async () => {
  const glyphs = await convert(document('<text:p>A<text:span text:style-name="Small">B<text:span>C</text:span>D</text:span>E</text:p>'));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEBody");
  assert.deepEqual(glyphs.map(g => g.fontSize), [12, 11, 11, 11, 12, 11, 11, 11, 11]);
});

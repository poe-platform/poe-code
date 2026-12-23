import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-terminal-line-font/expected.json" with {type: "json"};

// Exact ODT inputs and baselines recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. Terminal empty lines use paragraph fonts; leading/consecutive
// breaks retain their own metrics and middle breaks leave visible lines alone.
for (const sample of recorded) it(`matches recorded ODT line metrics: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-terminal-line-font/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.spans.map(s => s.text).join(""));
  let offset = 0;
  for (const span of sample.spans) for (const character of span.text) {
    const glyph = glyphs[offset++]!;
    assert.equal(glyph.unicode, character);
    assert.ok(Math.abs(page.height - glyph.baselineY - span.top) < 0.051,
      `${span.text} baseline: ${page.height - glyph.baselineY}, expected ${span.top}`);
    assert.equal(glyph.fontSize, span.size);
    assert.equal(glyph.fontName, span.font);
    assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
  }
});

// Import controls use the recorded Courier advances; only explicit false/0
// disables the existing terminal-span behavior. These are derived variants.
for (const [value, paragraph, group = "ooo:configuration-settings", type = "boolean"] of [
  ["false", true], ["0", true], [" false ", true], ["true", false], ["1", false],
  ["false", false, "ooo:view-settings"], ["false", false, "ooo:configuration-settings", "string"]
] as const) it(`imports terminal-line font compatibility: ${value}/${group}/${type}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-terminal-line-font/odt-terminal-line-font-Courier-New-24-break36.odt", import.meta.url)));
  const parts = readZipArchiveEntries(input);
  parts.set("settings.xml", new TextEncoder().encode(`<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="${group}"><config:config-item config:name="ApplyTextAttrToEmptyLineAtEndOfParagraph" config:type="${type}">${value}</config:config-item></config:config-item-set></office:settings></office:document-settings>`));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "AResetA");
  assert.ok(Math.abs(792 - glyphs[1]!.baselineY - (paragraph ? 128.4 : 142)) < 0.051);
});

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-endnote-kerning-paint/reference.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Relative X excludes label placement.
// Run the matrix once per painter, with smoke coverage for shared wrappers.
for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of reference)
if (route === "command" || route === "sync" || sample.name === "note-kern-fonts-endnote-Arial-11-kern1-AVATARToWA")
it(`paints endnote pairs on the Writer grid: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-kerning-paint/${sample.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  const start = glyphs.map(g => g.unicode).join("").indexOf(sample.text);
  assert.ok(start > 0);
  const target = glyphs.slice(start, start + sample.text.length), origin = target[0]!.matrix[4];
  for (const [index, glyph] of target.entries()) {
    assert.equal(glyph.unicode, sample.text[index]);
    assert.equal(glyph.fontName.replaceAll("-", ""), sample.font.replaceAll("-", ""));
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)), sample.color);
    assert.ok(Math.abs(glyph.matrix[4] - origin - sample.x[index]!) < 0.0001, `glyph ${index}: relative X ${glyph.matrix[4] - origin}, expected ${sample.x[index]!}`);
    assert.ok(Math.abs(glyph.baselineY - sample.y) < 0.0001);
  }
});

for (const route of ["command", "sync"] as const)
for (const decorated of [false, true])
it(`retains pair rounding across equivalent splits and restarts at formatting boundaries (${route}, decorated=${decorated})`, async () => {
  const sample = reference.find(sample => sample.name === "note-kern-fonts-endnote-Arial-11-kern1-AVATARToWA")!;
  const source = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-kerning-paint/${sample.name}.docx`, import.meta.url)));
  const properties = '<w:rFonts w:ascii="Arial"/><w:sz w:val="22"/><w:kern w:val="1"/>'
    + (decorated ? '<w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/>' : "");
  const run = (text: string, color: string) => `<w:r><w:rPr>${properties}<w:color w:val="${color}"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const outputs = [];
  for (const split of [false, true]) {
    const entries = readZipArchiveEntries(source);
    const xml = new TextDecoder().decode(entries.get("word/endnotes.xml"));
    const start = xml.indexOf("<w:r><w:rPr>"), end = xml.indexOf("</w:r>", start) + "</w:r>".length;
    const portions = ["3466A3", "B02030"].map(color => split
      ? run(sample.text.slice(0, 4), color) + run(sample.text.slice(4), color) : run(sample.text, color)).join("");
    entries.set("word/endnotes.xml", new TextEncoder().encode(xml.slice(0, start) + portions + xml.slice(end)));
    const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    const glyphs = display.glyphs.slice(6);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text.repeat(2));
    for (let portion = 0; portion < 2; portion++) {
      const glyphsInPortion = glyphs.slice(portion * sample.text.length, (portion + 1) * sample.text.length);
      const origin = glyphsInPortion[0]!.matrix[4];
      for (const [index, glyph] of glyphsInPortion.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - origin - sample.x[index]!) < 0.0001, `portion ${portion}, glyph ${index}`);
        assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
      }
    }
    outputs.push(display);
  }
  assert.deepEqual(outputs[1], outputs[0], "XML-only splits preserve glyphs and decorations");
});

import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const styles = new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>');

const runs = [
  ["", "  Before "],
  ['<w:vertAlign w:val="superscript"/><w:b/>', "Sup café"],
  ['<w:vertAlign w:val="baseline"/>', " Reset "],
  ['<w:vertAlign w:val="subscript"/><w:i/>', "Sub €"],
  ["", " After"]
] as const;
function document(repeat = 1) {
  const paragraph = runs.map(([properties, text]) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  return createStoredZipArchive({"word/styles.xml": styles, "word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${paragraph.repeat(repeat)}</w:p>${repeat > 1 ? '<w:sectPr><w:pgSz w:w="4320" w:h="5760"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr>' : ""}</w:body></w:document>`)});
}
function verify(bytes: Uint8Array, repeat = 1) {
  const pdf = PdfDocument.load(bytes);
  const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat().filter(g => g.unicode.trim());
  const expected = runs.map(([, text]) => text).join("").split(" ").join("").repeat(repeat);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected, "text order and Unicode survive export");
  let offset = 0;
  for (let i = 0; i < repeat; i++) for (const [properties, text] of runs) {
    const length = Array.from(text).filter(c => c.trim()).length;
    const script = properties.includes("superscript") ? 1 : properties.includes("subscript") ? -1 : 0;
    for (const glyph of glyphs.slice(offset, offset + length)) {
      const baseline = glyphs.find(g => g.fontSize === 11 && Math.abs(g.baselineY - glyph.baselineY) < 5)!;
      assert.ok(baseline, "each script remains near its surrounding baseline");
      if (script) {
        assert.ok(glyph.fontSize < 9, "script glyphs must be smaller");
        assert.ok((glyph.baselineY - baseline.baselineY) * script > 0.8, "script baseline must move in the requested direction");
        assert.equal(glyph.fontName, script > 0 ? "LiberationSans-Bold" : "LiberationSans-Italic");
      } else assert.equal(glyph.fontSize, 11, "explicit reset and adjacent runs retain baseline size");
      if (!script && repeat === 1) assert.equal(glyph.baselineY, glyphs[0]!.baselineY, "baseline resets must not inherit the preceding script's rise");
      assert.ok(glyph.bbox[1] > 50 && glyph.bbox[3] < 740, "glyphs stay inside the page");
    }
    offset += length;
  }
  if (repeat > 1) assert.ok(pdf.pageCount > 1, "wrapped scripts paginate");
}

for (const convert of [runSofficeCliSync, runSofficeCli]) for (const alignment of ["superscript", "subscript", "baseline"]) {
  it(`preserves direct vertAlign without other run properties (${convert.name}, ${alignment})`, async () => {
    const input = createStoredZipArchive({"word/styles.xml": styles, "word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>` +
      `<w:r><w:t>Before</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="${alignment}"/></w:rPr><w:t>Target</w:t></w:r>` +
      '<w:r><w:rPr><w:vertAlign w:val="baseline"/></w:rPr><w:t>Reset</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>')});
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeTargetResetAfter");
    assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(12)].every(g => g.baselineY === glyphs[0]!.baselineY && g.fontSize === 11));
    for (const glyph of glyphs.slice(6, 12)) {
      assert.equal(glyph.fontSize, alignment === "baseline" ? 11 : 6.4);
      const rise = alignment === "superscript" ? 4.35 : alignment === "subscript" ? -0.9 : 0;
      assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY - rise) < 0.0001);
    }
  });
}

for (const convert of [runSofficeCliSync, runSofficeCli]) for (const repeat of [1, 6]) {
  it(`preserves ordinary DOCX script geometry (${convert.name}, repeat=${repeat})`, async () => {
    const input = document(repeat), original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = await convert(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    verify(files.get("/input.pdf")!, repeat);
    assert.deepEqual(files.get("/input.docx"), original);
  });
}

for (const factory of [createSofficeCommand, createLibreofficeCommand]) {
  for (const failure of [undefined, "output limit", "cancel publication"] as const) it(`${factory.name} preserves scripts and atomic publication (${failure ?? "success"})`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(), previous = Uint8Array.of(1, 2, 3);
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort(new Error("cancel script publication"));
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const command = factory(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
      const convert = async () => command.execute({command: command.name, cwd: "/", env: {}, fs, signal: controller.signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure) {
        await assert.rejects(convert);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      } else {
        assert.equal((await convert()).exitCode, 0);
        verify(await readFuseFile(fs, "/input.pdf"));
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await backing.destroy(); }
  });
}

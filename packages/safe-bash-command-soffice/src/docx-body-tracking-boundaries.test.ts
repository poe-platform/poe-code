import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-body-tracking-boundaries/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM results. Compare relative
// origins so the independent page-origin rounding does not hide a boundary shift.
const source = await readFile(new URL("./fixtures/docx-body-tracking-boundaries/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  const run = (text: string, bold = false, color = "FF0000") => `<w:r><w:rPr><w:spacing w:val="${sample.tracking}"/><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="${color}"/>${bold ? "<w:b/>" : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const content = sample.variant === "single" ? run(sample.text)
    : run(sample.variant === "bold-leading" || sample.variant === "bold-none" ? "AV" : "AV ")
      + run(sample.variant === "bold-leading" ? " Mi  Wi" : sample.variant === "bold-none" ? "MiWi" : "Mi  Wi",
        sample.variant.startsWith("bold"), sample.variant === "color" ? "D02030" : "FF0000");
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  const start = xml.indexOf("<w:p>"), end = xml.indexOf("</w:p>", start) + "</w:p>".length;
  entries.set("word/document.xml", new TextEncoder().encode(xml.slice(0, start) + `<w:p>${content}</w:p>` + xml.slice(end)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of reference)
it(`keeps body tracking within matching formatting: ${sample.tracking} ${sample.variant} (${route})`, async () => {
  const input = fixture(sample), original = input.slice(), files = new Map([["/input.docx", input]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    // The buffered renderer already collapses the later repeated space. Keep
    // that behavior separate from the first/second run's tracking boundary.
    assert.equal(display.glyphs.map(g => g.unicode).join(""), route === "sync" ? sample.text.replace("  ", " ") : sample.text);
    const glyphs = display.glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, glyph] of glyphs.entries()) {
      const expected = sample.glyphs[index]!;
      assert.equal(glyph.unicode, expected.char);
      assert.equal(glyph.fontName.split("+").at(-1), expected.font);
      assert.equal(glyph.fontSize, expected.size);
      const {r, g, b} = glyph.color;
      [r, g, b].forEach((value, channel) => assert.ok(Math.abs(value - expected.color[channel]!) < 0.001));
      assert.ok(Math.abs(pdf.getPage(0).height - glyph.baselineY - expected.xy[1]!) < 0.01);
      if (route !== "sync" || index < 4 || sample.variant === "bold-none") {
        const actualX = glyph.matrix[4] - glyphs[0]!.matrix[4];
        const expectedX = expected.xy[0]! - sample.glyphs[0]!.xy[0]!;
        assert.ok(Math.abs(actualX - expectedX) < 0.15, `${glyph.unicode} relative x ${actualX}, expected ${expectedX}`);
      }
    }
  } finally {await fs.destroy();}
});

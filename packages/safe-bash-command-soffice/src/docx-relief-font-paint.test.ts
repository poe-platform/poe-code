import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-relief-font-paint/wasm.json" with {type: "json"};

const entries = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-relief-font-paint/plain.docx", import.meta.url))));
// Recorded LibreOffice WASM converter 2.7.2 controls: three fonts, two sizes,
// single/repeated glyphs and both relief directions, with twelve plain negatives.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.slice(0, 3))
it(`paints ${sample.font} ${sample.size} ${sample.text} ${sample.effect} using font glyphs (${route})`, async () => {
  const xml = new TextDecoder().decode(entries["word/document.xml"])
    .replaceAll('="Arial"', `="${sample.font}"`).replace('<w:sz w:val="24"/>', `<w:sz w:val="${sample.size * 2}"/>`)
    .replace("</w:rPr>", `${sample.effect === "plain" ? "" : `<w:${sample.effect}/>`}</w:rPr>`).replace("<w:t>A</w:t>", `<w:t>${sample.text}</w:t>`);
  const input = createStoredZipArchive({...entries, "word/document.xml": new TextEncoder().encode(xml)}), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(page.extractText().trim(), sample.text, "one semantic text copy");
    assert.equal(display.paths.length, 0, "relief must use font rasterization, not filled outlines");
    const shadow = display.glyphs.filter(g => g.actualText === ""), foreground = display.glyphs.filter(g => g.actualText !== "");
    assert.equal(foreground.map(g => g.unicode).join(""), sample.text);
    assert.equal(shadow.map(g => g.unicode).join(""), sample.effect === "plain" ? "" : sample.text);
    const expected = sample.glyphs as [string, string, number, number[], number[]][];
    for (const [i, glyph] of [...shadow, ...foreground].entries()) {
      const [text, font, size, color, origin] = expected[i]!;
      assert.equal(glyph.unicode, text); assert.equal(glyph.fontName, font); assert.equal(glyph.fontSize, size);
      assert.deepEqual(Object.values(glyph.color), color);
      assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.001);
      assert.ok(Math.abs(page.height - glyph.baselineY - origin[1]!) < 0.001);
    }
    for (const [i, glyph] of shadow.entries()) {
      const main = foreground[i]!;
      assert.deepEqual(glyph.charCode, main.charCode, "same encoded glyph IDs");
      assert.equal(glyph.fontName, main.fontName);
      assert.ok(display.operations!.findIndex(op => op.value === glyph) < display.operations!.findIndex(op => op.value === main));
    }
    if (shadow.length) assert.ok(new TextDecoder().decode(page.getRawContentStream()).includes("/Artifact <<"));
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const)
for (const bidi of [false, true])
it(`paints the complete relief pass before overlapping foreground glyphs (${route}, bidi=${bidi})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${bidi ? "<w:pPr><w:bidi/></w:pPr>" : ""}<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:imprint/></w:rPr><w:t>tttt</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const page = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0);
    assert.deepEqual(page.evaluateDisplayList().glyphs.map(g => g.actualText === ""), [true, true, true, true, false, false, false, false]);
    assert.equal(page.extractText().trim(), "tttt");
  } finally {await fs.destroy();}
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";
import { DocxStoryContent, DocxStoryLines, renderDocxStory } from "./docx-stories.js";
import { docxRunFont } from "./docx-run-font.js";
import reference from "./fixtures/docx-story-unbroken-soft-hyphen/reference.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original wide literal/element
// inputs from word-story-controls-parity.tar.xz (SHA256
// a48f1c8e6625b8be275ee47808ab658db1d0a9bcdc688545253b7ae02115fecc),
// including Arial/Times notes and the passing body control.
// Compare blue text and horizontal positions; note label placement is separate.
for (const route of ["command", "sync"] as const) for (const sample of reference)
it(`hides unbroken story soft hyphens: ${sample.file} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-unbroken-soft-hyphen/${sample.file}`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.color.b > g.color.r);
    const lines = new Map<number, string>();
    for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    assert.deepEqual([...lines.values()], sample.lines);
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, glyph] of glyphs.entries()) {
      const expected = sample.glyphs[index]! as [string, string, number, number];
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
      assert.equal(glyph.fontSize, expected[2]);
      assert.ok(Math.abs(glyph.matrix[4] - expected[3]) < 0.06,
        `${glyph.unicode} x=${glyph.matrix[4]}, expected ${expected[3]}`);
    }
    if (route === "command") {
      const editable = await runSofficeCli(["--convert-to", "docx", "--outdir", "/editable", "/input.docx"], files);
      assert.equal(editable.exitCode, 0, editable.stderr);
      const entries = readZipArchiveEntries(files.get("/editable/input.docx")!);
      for (const [name, bytes] of readZipArchiveEntries(input)) assert.deepEqual(entries.get(name), bytes);
    }
  } finally {await fs.destroy();}
});

it("keeps leading, repeated and trailing soft hyphens in authored story chunks only", () => {
  const content = new DocxStoryContent(504, 200), style = {size: 12, fontFamily: docxRunFont("Courier New")};
  const text = "\u00adKeep Alpha\u00ad\u00adBeta\u00ad";
  for (const [index, char] of [...text].entries()) content.add(char, {...style, color: index < 13 ? "ff0000" : "0000ff"});
  content.endLine();
  const lines = renderDocxStory(content.parts, 504, 200, 1, 1);
  assert.equal(lines[0]!.runs.map(run => "text" in run ? run.text : "").join(""), "Keep AlphaBeta");
  assert.equal(content.parts.map(part => "text" in part ? part.text : "").join(""), text + "\n");
  const suffix = lines[0]!.runs.find(run => "text" in run && run.text === "Beta");
  assert.ok(suffix && "text" in suffix);
  assert.equal(suffix.color, "0000ff");
  assert.ok(Math.abs(suffix.x - 72) < 0.001);
});

it("excludes soft hyphens from story tab lookahead and kerned paragraph advances", () => {
  const style = {size: 12, fontFamily: docxRunFont("Courier New"), autoKerning: true};
  const lines = new DocxStoryLines(504, 200);
  lines.addParagraphText("Keep Alpha\u00adBeta", style); lines.endParagraph(new AbortController().signal);
  assert.equal(lines.lines[0]!.runs.map(run => "text" in run ? run.text : "").join(""), "Keep AlphaBeta");
  const render = (text: string) => renderDocxStory([{alignment: "left", tabStops: [{position: 180, alignment: "right"}]}, {text, ...style}, {text: "\n", paragraphEnd: true}], 504, 200, 1, 1);
  assert.deepEqual(render("\tKeep Alpha\u00adBeta"), render("\tKeep Alpha\u2060Beta"));
});

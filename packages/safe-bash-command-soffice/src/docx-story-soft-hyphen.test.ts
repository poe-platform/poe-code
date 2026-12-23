import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";
import { DocxStoryContent, DocxStoryLines, renderDocxStory } from "./docx-stories.js";
import { docxRunFont } from "./docx-run-font.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import reference from "./fixtures/docx-story-soft-hyphen/reference.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original inputs and blue-line
// expectations from word-story-controls-parity.tar.xz, SHA256
// a48f1c8e6625b8be275ee47808ab658db1d0a9bcdc688545253b7ae02115fecc.
// Compare line membership and font; unrelated page placement and
// unbroken soft-hyphen advance are outside this regression's scope.
for (const route of ["command", "sync"] as const) for (const sample of reference)
it(`fits ${sample.kind} in ${sample.file} (${route})`, async t => {
  if (route === "command" && sample.file.endsWith("-element.docx")) {
    const stream = RetainedOfficeBlocks.prototype.streamBlock;
    t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
      for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
    });
  }
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-soft-hyphen/${sample.file}`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const files = new Map([["/input.docx", input]]);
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
    for (const glyph of glyphs) {
      lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), sample.font === "Courier New" ? "LiberationMono" : sample.font === "Arial" ? "LiberationSans" : "LiberationSerif");
    }
    assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
    if (route === "command" && sample.file.endsWith("-element.docx")) {
      const editable = await runSofficeCli(["--convert-to", "docx", "--outdir", "/editable", "/input.docx"], files);
      assert.equal(editable.exitCode, 0, editable.stderr);
      const entries = readZipArchiveEntries(files.get("/editable/input.docx")!);
      for (const [name, bytes] of readZipArchiveEntries(input)) assert.deepEqual(entries.get(name), bytes);
    }
  } finally {await fs.destroy();}
});

for (const split of [false, true])
it(`retains source and run styles when choosing a soft hyphen (${split})`, () => {
  const content = new DocxStoryContent(85, 200), style = {size: 12, fontFamily: docxRunFont("Courier New")};
  const text = "Keep Alpha\u00adBeta";
  for (const [index, char] of [...text].entries()) content.add(char, split ? {...style, color: index < 11 ? "ff0000" : "0000ff"} : style);
  content.endLine(); content.add("Reset", style); content.endLine();
  const lines = renderDocxStory(content.parts, 85, 200, 1, 1);
  assert.deepEqual(lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep Alpha-", "Beta", "Reset"]);
  assert.equal(content.parts.map(part => "text" in part ? part.text : "").join(""), text + "\nReset\n");
  if (split) {
    assert.ok(lines[0]!.runs.every(run => "text" in run && run.color === "ff0000"));
    assert.ok(lines[1]!.runs.every(run => "text" in run && run.color === "0000ff"));
  }
});

it("preserves the story height limit with discretionary breaks", () => {
  const lines = new DocxStoryLines(85, 15);
  assert.throws(() => {lines.add("Keep Alpha\u00adBeta", {size: 12, fontFamily: docxRunFont("Courier New")}); lines.endLine();}, /does not fit/);
});

for (const [text, width, expected] of [
  ["Keep Alpha\u00adBeta", 76, ["Keep", "AlphaBeta"]],
  ["Keep Alpha\u00adBeta", 150, ["Keep AlphaBeta"]],
  ["Keep Al\u00adpha\u00adBeta", 85, ["Keep Alpha-", "Beta"]],
  ["Keep Alpha\u00ad\u00adBeta\u00ad", 85, ["Keep Alpha-", "Beta"]],
  ["Keep Alpha\u00ad\ufeffBeta", 85, ["Keep", "AlphaBeta"]],
] as const)
it(`selects only a fitting soft hyphen: ${text}, ${width}`, () => {
  const lines = new DocxStoryLines(width, 200);
  lines.add(text, {size: 12, fontFamily: docxRunFont("Courier New")}); lines.endLine();
  assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), expected);
});

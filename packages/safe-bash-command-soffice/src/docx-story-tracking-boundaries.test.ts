import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { DocxStoryLines, renderDocxStory } from "./docx-stories.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-story-tracking-boundaries/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM results. Compare relative
// origins so the independent page-origin rounding does not hide a boundary shift.
const sources: Record<string, Uint8Array> = {
  header: await readFile(new URL("./fixtures/docx-story-tracking-boundaries/header.docx", import.meta.url)),
  footer: await readFile(new URL("./fixtures/docx-story-tracking-boundaries/footer.docx", import.meta.url))
};
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(sources[sample.region]!);
  const run = (text: string, bold = false, color = "FF0000") => `<w:r><w:rPr><w:spacing w:val="${sample.tracking}"/><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="${color}"/>${bold ? "<w:b/>" : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const content = sample.variant === "single" ? run(sample.text)
    : run(sample.variant === "bold-leading" || sample.variant === "bold-none" ? "AV" : "AV ")
      + run(sample.variant === "bold-leading" ? " Mi  Wi" : sample.variant === "bold-none" ? "MiWi" : "Mi  Wi",
        sample.variant.startsWith("bold"), sample.variant === "color" ? "D02030" : "FF0000");
  const path = `word/${sample.region}-script.xml`;
  const xml = new TextDecoder().decode(entries.get(path));
  const start = xml.indexOf("<w:p>"), end = xml.indexOf("</w:p>", start) + "</w:p>".length;
  entries.set(path, new TextEncoder().encode(xml.slice(0, start) + `<w:p>${content}</w:p>` + xml.slice(end)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const route of ["command", "sync", "file", "async"] as const)
// Command and sync cover the two renderers; wrappers retain route smoke checks.
for (const sample of route === "command" || route === "sync" ? reference : reference.filter(sample => sample.tracking === -20 && sample.variant === "bold-trailing"))
it(`keeps ${sample.region} tracking within matching formatting: ${sample.tracking} ${sample.variant} (${route})`, async () => {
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
    assert.equal(display.glyphs.filter(g => g.color.r > 0).map(g => g.unicode).join(""), sample.text);
    assert.equal(display.glyphs.filter(g => g.color.r === 0).map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
    const glyphs = display.glyphs.filter(g => g.unicode.trim() && g.color.r > 0);
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, glyph] of glyphs.entries()) {
      const expected = sample.glyphs[index]!;
      assert.equal(glyph.unicode, expected.char);
      assert.equal(glyph.fontName.split("+").at(-1), expected.font);
      assert.equal(glyph.fontSize, expected.size);
      const {r, g, b} = glyph.color;
      [r, g, b].forEach((value, channel) => assert.ok(Math.abs(value - expected.color[channel]!) < 0.001));
      assert.ok(Math.abs(pdf.getPage(0).height - glyph.baselineY - expected.xy[1]!) < 0.01);
      const actualX = glyph.matrix[4] - glyphs[0]!.matrix[4];
      const expectedX = expected.xy[0]! - sample.glyphs[0]!.xy[0]!;
      assert.ok(Math.abs(actualX - expectedX) < 0.15, `${glyph.unicode} relative x ${actualX}, expected ${expectedX}`);
    }
  } finally {await fs.destroy();}
});

for (const changed of [false, true]) {
  const first = {size: 12, characterSpacing: -20, color: "FF0000"};
  const second = {...first, color: changed ? "0000FF" : first.color};
  it(`wraps stories at ${changed ? "changed" : "matching"} formatting`, () => {
    const lines = new DocxStoryLines(19.01, 100, 0, false, text => text.length * 10);
    lines.add("A", first);
    lines.add("V", second);
    lines.endLine();
    assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), changed ? ["A", "V"] : ["AV"]);
  });

  it(`aligns story tabs through ${changed ? "changed" : "matching"} formatting`, () => {
    const lines = renderDocxStory([
      {alignment: "left", tabStops: [{position: 100, alignment: "right"}]},
      {...first, text: "\tA"}, {...second, text: "V\n"}
    ], 200, 100, 1, 1, "decimal", false, text => text.length * 10);
    const runs = lines[0]!.runs.filter(run => "text" in run && run.text.trim());
    assert.ok(Math.abs(runs[0]!.x - (changed ? 80 : 81)) < 0.01);
    assert.ok(Math.abs(runs.at(-1)!.x + (changed ? 10 : 19) - 100) < 0.01);
  });
}

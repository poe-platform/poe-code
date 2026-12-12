import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = `<m:f><m:num>${run("x")}</m:num><m:den>${run("y")}</m:den></m:f>`;
function document(degree: string, operand: string, properties = '<m:radPr><m:degHide m:val="0"/></m:radPr>') {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    `<w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath><m:rad>${properties}<m:deg>${run(degree)}</m:deg><m:e>${operand}</m:e></m:rad></m:oMath>` +
    '<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p></w:body></w:document>')});
}

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["cube", "fourth", "nested", "wide"] as const)
it(`retains a visible root degree and radical geometry (${mode}, ${sample})`, async () => {
  const input = ["cube", "fourth"].includes(sample) ? new Uint8Array(readFileSync(new URL(`./fixtures/math-root-degree/${sample}-root.docx`, import.meta.url)))
    : document(sample === "nested" ? "4" : "123", sample === "nested" ? fraction : run("16"));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let stderr = "";
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const display = pdf.getPage(0).evaluateDisplayList();
    const degree = display.glyphs.filter(glyph => glyph.fontSize < 8);
    const operand = display.glyphs.filter(glyph => (sample === "cube" ? "8" : sample === "nested" ? "xy" : "16").includes(glyph.unicode) && glyph.fontSize >= 8);
    assert.equal(degree.map(glyph => glyph.unicode).join(""), sample === "cube" ? "3" : sample === "wide" ? "123" : "4");
    assert.ok(degree.every(glyph => Math.abs(glyph.fontSize - 7.2) < 0.001), "root degree is 60% of the 12pt equation, as in LibreOffice WASM");
    assert.ok(Math.max(...degree.map(glyph => glyph.bbox[2])) < Math.min(...operand.map(glyph => glyph.bbox[0])), "degree is left of the operand");
    assert.ok(degree[0]!.baselineY > Math.max(...operand.map(glyph => glyph.baselineY)) + 2, "degree is raised above the operand");
    assert.equal(display.paths.length, sample === "nested" ? 2 : 1);
    const strokes = display.paths.slice(-1).map(path => {
      assert.ok(path.strokeColor && path.strokeWidth > 0);
      return path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
    });
    const bar = strokes[0]!;
    assert.ok(bar[0]!.x < Math.min(...operand.map(glyph => glyph.bbox[0])));
    assert.ok(bar[1]!.x >= Math.max(...operand.map(glyph => glyph.bbox[2])));
    assert.ok(bar.every(point => point.y > Math.max(...operand.map(glyph => glyph.bbox[3]))), "overbar clears even a nested operand");
    const radical = display.glyphs.find(glyph => glyph.unicode === "√")!;
    assert.ok(Math.min(...degree.map(glyph => glyph.bbox[1])) > radical.baselineY, "degree clears the radical tip");
    if (sample === "cube" || sample === "fourth") {
      // Supplied @matbee/libreoffice-converter 2.7.2 WASM PDF: degree baseline
      // 78.45pt, operand baseline 85pt from page top. A fresh fourth-root
      // conversion has the same separation and rise (bar start differs by 0.15pt).
      assert.ok(Math.abs(degree[0]!.baselineY - operand[0]!.baselineY - 6.55) < 0.2);
      assert.ok(Math.abs(operand[0]!.bbox[0] - degree[0]!.bbox[0] - (sample === "cube" ? 6.65 : 6.5)) < 0.2, "WASM degree-to-operand separation");
      assert.ok(Math.abs(bar[0]!.y - operand[0]!.baselineY - 10.95) < 0.2, "WASM overbar height");
      assert.ok(Math.abs(bar[0]!.x - operand[0]!.bbox[0] + (sample === "cube" ? 0.95 : 0.8)) < 0.2, "WASM overbar start");
      assert.ok(Math.abs(bar[1]!.x - operand.at(-1)!.bbox[2]) < 0.2, "WASM overbar ends at operand advance");
    } else {
      assert.ok(display.glyphs[5]!.bbox[2] < Math.min(...degree.map(glyph => glyph.bbox[0])), "preceding prose clears degree");
      assert.ok(display.glyphs.at(-5)!.bbox[0] > bar[1]!.x, "following prose clears overbar");
    }
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), sample === "cube" ? "3√8" : sample === "fourth" ? "4√16" : sample === "nested" ? "Before4√xyafter" : "Before123√16after");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const properties of ["", "<m:radPr/>", '<m:radPr><m:degHide m:val="false"/></m:radPr>', '<m:radPr><m:degHide m:val="off"/></m:radPr>'])
it(`accepts visible-degree defaults and false spellings (${properties})`, async () => {
  const files = new Map([["/input.docx", document("5", run("32"), properties)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).extractText("raw").split(/\s+/).join(""), "Before5√32after");
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for visible-root ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("3", run("8")), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel root publication"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

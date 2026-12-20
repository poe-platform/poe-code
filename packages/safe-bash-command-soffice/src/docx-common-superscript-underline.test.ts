import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function fixture(size: number, common: boolean) {
  const runs = ["A", "B", "C"].map((text, index) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/>${index === 1 ? '<w:vertAlign w:val="superscript"/>' : ""}${index === 1 || index === 0 && common ? '<w:u w:val="single"/>' : ""}</w:rPr><w:t>${text}</w:t></w:r>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${runs}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`)
  });
}

// Recorded LibreOffice WASM 24.8.8.0.0 / Matbee 2.7.2, ordinary Arial ABC.
// B stays raised; only a contiguous A+B selection uses A's underline font.
const references = [
  {size: 12, paint: 7, baseline: 708.75, raised: 713.5, x: [90.1, 98.1, 102.75],
    common: [[90, 98, 707.45, 0.6], [98, 102.6, 707.45, 0.6]], isolated: [[98.1, 102.7, 712.7, 0.4]]},
  {size: 24, paint: 13.9, baseline: 697.45, raised: 706.9, x: [90.1, 106.1, 115.35],
    common: [[90, 106, 694.85, 1.3], [106, 115.2, 694.85, 1.3]], isolated: [[106.1, 115.3, 705.4, 0.7]]}
] as const;
for (const route of ["command", "sync"] as const)
for (const reference of references)
for (const common of [false, true])
it(`retains recorded ${reference.size}pt ${common ? "common" : "isolated"} superscript underline (${route})`, async () => {
  const input = fixture(reference.size, common), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      bytes = await readFuseFile(fs, "/input.pdf");
    } finally { await fs.destroy(); }
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(bytes), page = pdf.getPage(0);
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.width, 612);
  assert.equal(page.height, 792);
  const {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - reference.x[index]!) < 0.000016);
    assert.ok(Math.abs(glyph.baselineY - (index === 1 ? reference.raised : reference.baseline)) < 0.000001);
    assert.equal(glyph.fontSize, index === 1 ? reference.paint : reference.size);
    assert.equal(glyph.fontName, "LiberationSans");
  }
  const strokes = paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    return [start.x, end.x, start.y, path.strokeWidth].map(value => Math.round(value * 1e6) / 1e6);
  });
  assert.deepEqual(strokes, common ? reference.common : reference.isolated);
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves a common superscript selection and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture(12, true), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel common underline");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function fixture(common: boolean, sub: boolean, xsize = 12, kind = "single") {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const underline = `<w:u w:val="${kind}"/>`;
  const body = run("A") + run("X", `<w:sz w:val="${xsize * 2}"/>` + (common ? underline : ""))
    + run("Y", '<w:vertAlign w:val="superscript"/>' + underline)
    + run("Z", '<w:vertAlign w:val="subscript"/>' + (sub ? underline : "")) + run("D");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${body}</w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten AXYZD pages.
// itrpaint.cxx IsUnderlineBreak and CheckSpecialUnderline stop the common
// selection at negative escapement; Z keeps its own lowered paint origin.
// X24/Y12 select the ordinary 24pt font independently of the 7pt glyph.
// Its two-blank stretch cannot shrink below one selected-font blank (6.6pt).
// Isolated double superscripts use the same local origin and layout span as
// single ones; only the stroke offsets and thickness change.
// Same-size X/Y double selections keep both strokes on the common baseline.
const commonDouble = [[80, 88, 707.85, 0.4], [80, 88, 706.55, 0.4],
  [88, 92.6, 707.85, 0.4], [88, 92.6, 706.55, 0.4]];
const references = {
  12: {
    baseline: 708.75, raised: 713.5, lowered: 707.75,
    common: [[80, 88, 707.45, 0.6], [88, 92.6, 707.45, 0.6]],
    isolated: [[88.1, 92.7, 712.7, 0.4]], double: [[88.1, 92.7, 713, 0.2], [88.1, 92.7, 712.1, 0.2]], sub: [92.75, 96.95, 706.95, 0.4]
  },
  24: {
    baseline: 697.45, raised: 702.2, lowered: 696.45,
    common: [[80, 96, 694.85, 1.3], [96, 102.6, 694.85, 1.3]],
    isolated: [[96.1, 100.7, 701.4, 0.4]], double: [[96.1, 100.7, 701.7, 0.2], [96.1, 100.7, 700.8, 0.2]], sub: []
  }
};
for (const route of ["command", "sync"] as const)
for (const kind of ["single", "double"] as const)
for (const xsize of [12, 24] as const)
for (const common of kind === "single" || xsize === 12 ? [false, true] : [false])
for (const sub of kind === "single" && xsize === 12 ? [false, true] : [false])
it(`ends ${common ? "common" : "isolated"} ${kind} underline before subscript (underlined=${sub}, X${xsize}, ${route})`, async () => {
  const reference = references[xsize];
  const input = fixture(common, sub, xsize, kind), original = input.slice();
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
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
      fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}});
      assert.equal(result.exitCode, 0, stderr);
      fs.read = read; fs.write = write;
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
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "AXYZD");
  const x = xsize === 12 ? [72.1, common ? 80.1 : 80.09199523925781, 88.1, 92.75, 97]
    : [72.1, 80.1, 96.1, 100.75, 105];
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - x[index]!) < 0.000016, "recorded glyph origin within PDF float precision");
    assert.ok(Math.abs(glyph.baselineY - (index === 2 ? reference.raised : index === 3 ? reference.lowered : reference.baseline)) < 0.000001);
    assert.equal(glyph.fontSize, index === 2 || index === 3 ? 7 : index === 1 ? xsize : 12);
    assert.equal(glyph.fontName, "LiberationSans");
  }
  const strokes = paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    return [start.x, end.x, start.y, path.strokeWidth].map(value => Math.round(value * 1e6) / 1e6);
  });
  assert.deepEqual(strokes, [...(common ? kind === "double" ? commonDouble : reference.common : kind === "double" ? reference.double : reference.isolated), ...(sub ? [reference.sub] : [])]);
});

for (const xsize of [12, 24])
for (const kind of ["single", "double"] as const)
for (const common of kind === "double" && xsize === 12 ? [false, true] : [kind === "single"])
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves a ${common ? "common" : "isolated"} ${kind} underline and existing PDF on ${failure} (X${xsize})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture(common, kind === "single" && xsize === 12, xsize, kind), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel subscript underline");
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

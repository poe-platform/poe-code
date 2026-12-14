import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const matrix = (rows: string[][]) => `<m:m>${rows.map(row => `<m:mr>${row.map(cell => `<m:e>${cell}</m:e>`).join("")}</m:mr>`).join("")}</m:m>`;
const archive = (equation: string, before = "", after = "") => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `${before}<m:oMath>${equation}</m:oMath>${after}</w:p></w:body></w:document>`)});
const rectangle = matrix([
  [run("11"), '<m:f><m:num>' + run("2") + '</m:num><m:den>' + run("3") + '</m:den></m:f>', run("4444")],
  [run("5"), run("66"), run("7")]
]);

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "rectangle"] as const)
it(`renders selectable, aligned matrix cells (${mode}, ${sample})`, async () => {
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-matrix/math-matrix.docx", import.meta.url)))
    : archive(rectangle, '<w:r><w:t>Before</w:t></w:r>', '<w:r><w:t>After</w:t></w:r>');
  const original = input.slice(), files = new Map([["/matrix.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/matrix.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/matrix.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/matrix.pdf") : files.get("/output/matrix.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), sample === "reference" ? "1234" : "Before112344445667After");
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), sample === "reference" ? "1234" : "Before112344445667After");
    if (sample === "reference") {
      // LibreOffice WASM 24.8.8 reference: x=90.1/107.6, top-origin baselines=82.75/97.1.
      for (const [index, glyph] of glyphs.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - (index % 2 ? 107.6 : 90.1)) < 1, `column ${index}: ${glyph.matrix[4]}`);
        assert.ok(Math.abs(glyph.baselineY - (792 - (index < 2 ? 82.75 : 97.1))) < 1, `row ${index}: ${glyph.baselineY}`);
        assert.equal(glyph.fontSize, 12);
      }
      assert.equal(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
      assert.equal(glyphs[2]!.baselineY, glyphs[3]!.baselineY);
      assert.equal(display.paths.length, 0);
    } else {
      const group = (text: string) => glyphs.filter(g => text.includes(g.unicode));
      const center = (text: string) => {
        const cells = group(text);
        return (cells[0]!.matrix[4] + cells.at(-1)!.matrix[4] + cells.at(-1)!.advanceWidth) / 2;
      };
      // Ink bearings and kerning shift advance-box centers within a point.
      assert.ok(Math.abs(center("1") - center("5")) < 0.6);
      assert.ok(Math.abs(center("2") - center("6")) < 0.6);
      assert.ok(Math.abs(center("4") - center("7")) < 0.6);
      assert.equal(group("1")[0]!.baselineY, group("4")[0]!.baselineY);
      assert.equal(group("5")[0]!.baselineY, group("6")[0]!.baselineY);
      assert.ok(Math.min(...group("1234").map(g => g.bbox[1])) > Math.max(...group("567").map(g => g.bbox[3])), "tall cells clear the next row");
      const inkX = (glyph: typeof glyphs[number]) => {
        const points = glyph.outline?.segments.flatMap(segment => segment.kind === "cubic"
          ? [segment.x1, segment.x2, segment.x] : "x" in segment ? [segment.x] : []);
        assert.ok(points?.length);
        return points;
      };
      assert.ok(Math.max(...inkX(glyphs[5]!)) < Math.min(...group("123456789").flatMap(inkX)));
      assert.ok(glyphs.at(-5)!.bbox[0] >= Math.max(...group("123456789").map(g => g.bbox[2])) - 0.01, "following prose clears the matrix");
      assert.equal(display.paths.length, 1, "fraction bar survives placement inside a matrix");
    }
    assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558 && g.bbox[1] >= 54 && g.bbox[3] <= 740));
    assert.deepEqual(files.get("/matrix.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/matrix.docx"), original);
  } finally { await fs.destroy(); }
});

for (const [failure, equation] of [
  ["ragged rows", matrix([[run("1"), run("2")], [run("3")]])],
  ["empty matrix", "<m:m/>"],
  ["invalid row", "<m:m><m:mr><m:r><m:t>1</m:t></m:r></m:mr></m:m>"],
  ["unsupported properties", '<m:m><m:mPr><m:cGp m:val="100"/></m:mPr><m:mr><m:e/></m:mr></m:m>'],
  ["node limit", matrix(Array.from({length: 9}, () => Array.from({length: 10}, () => run("1"))))],
  ["text limit", matrix([[run("1".repeat(4097))]])],
  ["depth limit", Array.from({length: 6}).reduce<string>(value => matrix([[value]]), run("1"))],
  ["column bounds", matrix([[run("1".repeat(100))]])],
  ["output limit", rectangle],
  ["cancel publication", rectangle]
]) it(`preserves source and previous output on matrix ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel matrix publication"));
    return backing.publish!(...args);
  }};
  const input = archive(equation!), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/matrix.docx", input); await writeFuseFile(fs, "/matrix.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/matrix.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else assert.equal((await convert()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/matrix.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/matrix.docx"), original);
  } finally { await backing.destroy(); }
});

for (const convert of [runSofficeCliSync, runSofficeCli]) {
  it(`keeps empty and nested matrix cells in their columns (${convert.name})`, async () => {
    const equation = matrix([["", run("1"), ""], [matrix([[run("2")], [run("3")]]), "", run("4")]]).replace("<m:m>", "<m:m><m:mPr/>");
    const files = new Map([["/matrix.docx", archive(equation)]]);
    const result = await convert(["--convert-to", "pdf", "/matrix.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/matrix.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "1234");
    const [one, two, three, four] = glyphs;
    assert.ok(Math.abs(two!.matrix[4] - three!.matrix[4]) < 0.2, "ink-centered cells retain their column");
    assert.ok(two!.matrix[4] < one!.matrix[4] && one!.matrix[4] < four!.matrix[4]);
    assert.ok(one!.bbox[1] > two!.bbox[3] && two!.bbox[1] > three!.bbox[3]);
  });

  it(`reserves page space for a tall matrix (${convert.name})`, async () => {
    const filler = '<w:p><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(36);
    const files = new Map([["/matrix.docx", archive(rectangle, '</w:p>' + filler + '<w:p>', '<w:r><w:t>tail</w:t></w:r>')]]);
    const result = await convert(["--convert-to", "pdf", "/matrix.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/matrix.pdf")!);
    assert.equal(pdf.pageCount, 2);
    const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "112344445667tail");
    assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558 && g.bbox[1] >= 54 && g.bbox[3] <= 740));
  });
}

// Matbee 2.7.2 / LibreOffice WASM 24.8.8 PDFs, retained with their DOCX inputs.
for (const name of ["math-matrix", "math-matrix-zero", "math-matrix-three", "math-matrix-wide"])
it(`matches WASM matrix column origins and row baselines (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-matrix/${name}.docx`, import.meta.url)));
  const reference = PdfDocument.load(readFileSync(new URL(`./fixtures/math-matrix/${name}-wasm.pdf`, import.meta.url)))
    .getPage(0).evaluateDisplayList().glyphs;
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/matrix.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/matrix.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/matrix.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), reference.map(g => g.unicode).join(""));
    const origins = name === "math-matrix-wide" ? [0, 3, 4, 5] : glyphs.map((_, i) => i);
    for (const i of origins) {
      const actual = glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4];
      const expected = reference[i]!.matrix[4] - reference[0]!.matrix[4];
      assert.ok(Math.abs(actual - expected) < 0.1, `cell ${i}: relative x ${actual}, expected ${expected}`);
      assert.ok(Math.abs(glyphs[i]!.baselineY - reference[i]!.baselineY) < 0.1, `cell ${i}: baseline`);
    }
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), reference.map(g => g.unicode).join(""));
    assert.deepEqual(await readFuseFile(fs, "/matrix.docx"), input);
  } finally { await fs.destroy(); }
});

for (const columns of [4, 8, 16])
it(`keeps the reference zero-cell pitch across ${columns} columns`, () => {
  const input = archive(matrix([Array.from({length: columns}, () => run("0"))]));
  const files = new Map([["/matrix.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/matrix.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/matrix.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, columns);
  for (const [i, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - i * 17.15) < 0.05);
    assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
  }
});

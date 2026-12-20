import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const array = (rows: string[]) => `<m:eqArr><m:eqArrPr/>${rows.map(row => `<m:e>${row}</m:e>`).join("")}</m:eqArr>`;
const document = (equation: string, before = "", after = "") => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `${before}<m:oMath>${equation}</m:oMath>${after}</w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "single", "inline"] as const)
it(`stacks equation rows without overlapping prose (${mode}, ${sample})`, async () => {
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-equation-array.docx", import.meta.url)))
    : document(array(sample === "single" ? [run("x=1")] : [run("x=1"), run("y=222"), run("z=3")]),
      '<w:r><w:t>Before</w:t></w:r>', '<w:r><w:t>After</w:t></w:r></w:p><w:p><w:r><w:t>Below</w:t></w:r>');
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    // The shaped renderer batches prose and may use ligatures; inspect math separately.
    const math = sample === "reference" ? glyphs : glyphs.filter(g => g.fontName !== glyphs[0]!.fontName);
    const prose = sample === "reference" ? [] : glyphs.filter(g => g.fontName === glyphs[0]!.fontName);
    assert.equal(prose.map(g => g.unicode).join(""), sample === "reference" ? "" : "BeforeAfterBelow");
    assert.equal(math.map(g => g.unicode).join(""), sample === "reference" ? "x=1y=2" : sample === "single" ? "x=1" : "x=1y=222z=3");
    const rows = sample === "reference" ? [math.slice(0, 3), math.slice(3)] :
      sample === "single" ? [math] : [math.slice(0, 3), math.slice(3, 8), math.slice(8)];
    for (const [index, row] of rows.entries()) {
      assert.ok(row.every(g => g.baselineY === row[0]!.baselineY));
      if (index) assert.ok(Math.min(...rows[index - 1]!.map(g => g.bbox[1])) > Math.max(...row.map(g => g.bbox[3])), "rows have separate, nonoverlapping baselines");
    }
    if (sample === "reference") {
      // Actual pinned LibreOffice WASM baselines: 82.8 and 96.7pt from page top.
      assert.ok(Math.abs(rows[0]![0]!.baselineY - rows[1]![0]!.baselineY - 13.9) < 1);
    } else {
      assert.ok(prose[5]!.bbox[2] < Math.min(...math.map(g => g.bbox[0])));
      assert.ok(prose[6]!.bbox[0] >= Math.max(...math.map(g => g.bbox[2])) - 0.01);
      assert.ok(Math.max(...prose.slice(-5).map(g => g.bbox[3])) < Math.min(...math.map(g => g.bbox[1])), "next paragraph clears the full array");
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  array([run("x".repeat(4097))]), array(Array.from({length: 90}, () => run("x"))),
  array(['<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17)]),
  '<m:eqArr/>', '<m:eqArr><m:r><m:t>x</m:t></m:r></m:eqArr>',
  '<m:eqArr><m:eqArrPr><m:unknown/></m:eqArrPr><m:e/></m:eqArr>'
])
it(`rejects malformed or over-budget equation arrays atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves equation array source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(array([run("x=1"), run("y=2")])), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel array publication"));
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

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 exports, paired with their inputs.
for (const name of ["math-array-zero", "math-array-three", "math-equation-array"])
it(`matches WASM relative equation row origins without changing pitch (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-array/${name}.docx`, import.meta.url)));
  const reference = PdfDocument.load(readFileSync(new URL(`./fixtures/math-array/${name}-wasm.pdf`, import.meta.url)))
    .getPage(0).evaluateDisplayList().glyphs;
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), reference.map(g => g.unicode).join(""));
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), reference.map(g => g.unicode).join(""));
    const starts = glyphs.map((g, i) => i === 0 || g.baselineY !== glyphs[i - 1]!.baselineY ? i : -1).filter(i => i >= 0);
    for (const i of starts) {
      const actual = glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4];
      const expected = reference[i]!.matrix[4] - reference[0]!.matrix[4];
      assert.ok(Math.abs(actual - expected) < 0.1, `row ${i}: relative origin ${actual}, expected ${expected}`);
      assert.ok(Math.abs((glyphs[0]!.baselineY - glyphs[i]!.baselineY) -
        (reference[0]!.baselineY - reference[i]!.baselineY)) < 0.03, "unchanged row pitch");
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await fs.destroy(); }
});

for (const rows of [["111", "4444", "2"], ["f", "xxx", "j"]])
it(`centers a wider middle row with glyph bearings (${rows.join(",")})`, () => {
  const input = document(array(rows.map(run)), '<w:r><w:t>Before</w:t></w:r>', '<w:r><w:t>After</w:t></w:r>');
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const math = glyphs.filter(g => g.fontName !== glyphs[0]!.fontName);
  const prose = glyphs.filter(g => g.fontName === glyphs[0]!.fontName);
  assert.equal(prose.map(g => g.unicode).join(""), "BeforeAfter");
  assert.equal(math.map(g => g.unicode).join(""), rows.join(""));
  const starts = [0, rows[0]!.length, rows[0]!.length + rows[1]!.length];
  // Digit offsets from the WASM control, reordered to put its widest row in the middle.
  // Italic metric rectangles (pt): f=[-0.5,5.35], xxx=[-0.75,16.55], j=[-1.9,3.7].
  const offsets = rows[0] === "111" ? [3.5, 0, 9.1] : [5.475, 0, 7];
  for (const [i, start] of starts.entries()) {
    assert.ok(Math.abs(math[start]!.matrix[4] - math[starts[1]!]!.matrix[4] - offsets[i]!) < 0.1);
    if (i) assert.ok(Math.abs(math[starts[i - 1]!]!.baselineY - math[start]!.baselineY - 13.892) < 0.01);
  }
  assert.ok(prose[5]!.bbox[2] < Math.min(...math.map(g => g.bbox[0])), "preceding prose clears ink");
  assert.ok(prose[6]!.bbox[0] >= Math.max(...math.map(g => g.bbox[2])), "following prose clears ink");
});

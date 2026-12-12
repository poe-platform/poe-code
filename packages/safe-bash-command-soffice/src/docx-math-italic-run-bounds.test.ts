import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { docxMathBox } from "./docx-math.js";

type MathElement = Parameters<typeof docxMathBox>[0];
const node = (localName: string, children: MathElement[] = [], text = ""): MathElement => ({localName, children, text, attributes: []});
const run = (text: string, property = "") => node("r", [...(property ? [node("rPr", [node(property)])] : []), node("t", [], text)]);

// Relative glyph origins recorded from @matbee/libreoffice-converter 2.7.2
// WASM PDFs, LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
const samples = [
  {text: "fj", single: 3.280144, split: 8.5},
  {text: "jf", single: 3.280922, split: 5.4},
  {text: "xx", single: 5.315804, split: 7.85},
  {text: "WW", single: 9.995628, split: 12.8},
  {text: "11", single: 5.722031, split: 7.2}
];
for (const sample of samples)
for (const split of [false, true])
for (const barred of sample.text === "fj" ? [false, true] : [false])
it(`retains ${split ? "separate italic rectangles" : "single-token shaping"} for ${sample.text}${barred ? " under an overbar" : ""}`, async () => {
  const operand = (split ? [...sample.text] : [sample.text]).map(text => `<m:r><m:t>${text}</m:t></m:r>`).join("");
  const equation = barred ? `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${operand}</m:e></m:bar>` : operand;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    `<w:r><w:t>Before</w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const {glyphs, paths} = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), `Before${sample.text}After`);
    const distance = glyphs[7]!.matrix[4] - glyphs[6]!.matrix[4];
    const expected = split ? sample.split : sample.single;
    assert.ok(Math.abs(distance - expected) < 0.06, `${distance} vs ${expected}`);
    if (barred) {
      assert.equal(paths.length, 1);
      const points = paths[0]!.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
      assert.ok(Math.abs(points[1]!.x - points[0]!.x - (split ? 11.410 : 6.266)) < 0.1);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const property of ["", "nor", "lit"])
it(`keeps text fragments inside one lexical run (${property})`, () => {
  const fragments = run("f", property);
  const actual = docxMathBox(node("oMath", [{...fragments, children: [...fragments.children, node("t", [], "j")]}]));
  assert.ok(Math.abs((actual.runs[1]!.x - actual.runs[0]!.x) * 12 - measureStandard14TextWidth("f", property ? "Times-Roman" : "Times-Italic", 12)) < 1e-9);
  assert.ok(actual.runs.every(run => run.italic === !property));
});

for (const property of ["nor", "lit"])
it(`uses upright bounds for separate ${property} runs`, () => {
  const box = docxMathBox(node("oMath", [run("f", property), run("j", property)]));
  assert.ok(Math.abs((box.runs[1]!.x - box.runs[0]!.x) * 12 - 6.8) < 0.06);
  assert.ok(box.runs.every(run => !run.italic));
});

it("does not add a second gap at italic binary and unary operator boundaries", () => {
  for (const parts of [["f", "+", "j"], ["f+", "j"], ["f", "+j"], ["x", "=", "-j"], ["W", "/", "x"]]) {
    const expected = docxMathBox(node("oMath", [run(parts.join(""))]));
    for (const children of [parts.map(text => run(text)), parts.map(text => node("box", [node("e", [run(text)])]))]) {
      const actual = docxMathBox(node("oMath", children));
      actual.runs.forEach((run, index) => assert.ok(Math.abs(run.x - expected.runs[index]!.x) < 1e-9));
      assert.ok(Math.abs(actual.width - expected.width) < 1e-9);
    }
  }
});

for (const sample of samples)
it(`retains separate operand spacing through transparent wrappers (${sample.text})`, () => {
  const children = [...sample.text].map(text => run(text));
  assert.deepEqual(docxMathBox(node("oMath", children.map(child => node("box", [node("e", [child])])))),
    docxMathBox(node("oMath", children)));
});

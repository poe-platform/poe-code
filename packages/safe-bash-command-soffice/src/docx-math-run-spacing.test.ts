import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import { docxMathBox } from "./docx-math.js";

type MathElement = Parameters<typeof docxMathBox>[0];
const node = (localName: string, children: MathElement[] = [], text = ""): MathElement => ({localName, children, text, attributes: []});
function run(text: string, property = "") {
  return {localName: "r", text: "", attributes: [], children: [
    ...(property ? [{localName: "rPr", text: "", attributes: [], children: [{localName: property, text: "", attributes: [], children: []}]}] : []),
    {localName: "t", text, attributes: [], children: []}
  ]};
}

for (const property of ["", "nor", "lit"])
it(`spaces separate numeric operands, retaining a single token (${property})`, () => {
  const split = docxMathBox(node("oMath", [run("1", property), run("1", property), run("1", property)]));
  assert.deepEqual(split.runs.map(r => Math.round(r.x * 120) / 10), [0, 7.2, 14.4]);
  const single = docxMathBox(node("oMath", [run("111", property)]));
  assert.equal(single.runs.map(run => run.text).join(""), "111");
  assert.deepEqual(single, docxMathBox(node("oMath", [node("t", [], "111")])));
});

it("retains binary and unary operator spacing across run boundaries", () => {
  for (const parts of [["1", "+", "2"], ["1=", "+", "2"], ["1+", "-2"], ["11.1", "+", "11,1"], ["11.1=", "+", "2"], ["11.1+", "-2"]]) {
    assert.deepEqual(docxMathBox(node("oMath", parts.map(text => run(text)))),
      docxMathBox(node("oMath", [run(parts.join(""))])));
  }
});

it("scales nested script spacing and reserves its full width", () => {
  const box = docxMathBox(node("oMath", [node("sSup", [node("e", [run("x")]), node("sup", [run("1"), run("1"), run("1")])]), run("2")]));
  const digits = box.runs.slice(1, 4);
  assert.ok(Math.abs(digits[1]!.x - digits[0]!.x - 0.6 * 0.65) < 1e-9);
  assert.ok(Math.abs(digits[2]!.x - digits[1]!.x - 0.6 * 0.65) < 1e-9);
  assert.ok(Math.abs(box.runs[4]!.x - (digits[2]!.x + 0.5 * 0.65) - 0.1) < 1e-9);
});

for (const split of [false, true])
it(`converts the supplied numeric-run DOCX through SafeFS (split=${split})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-run-spacing/math-numeral-ones${split ? "-split" : ""}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "111");
    // Recorded @matbee/libreoffice-converter 2.7.2 WASM split-run positions.
    if (split) {
      const expected = [90, 97.2, 104.4];
      glyphs.forEach((glyph, i) => assert.ok(Math.abs(glyph.matrix[4] - expected[i]!) < 0.01));
    } else {
      assert.equal(glyphs[0]!.matrix[4], 90);
      assert.ok(glyphs[2]!.matrix[4] - glyphs[0]!.matrix[4] < 14.4);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const property of ["", "nor", "lit"])
it(`keeps decimal shaping inside each numeric run (${property})`, () => {
  const single = docxMathBox(node("oMath", [run("11.1", property)]));
  const separate = docxMathBox(node("oMath", [run("11.1", property), run("11.1", property)]));
  assert.equal(separate.runs.map(r => r.text).join(""), "11.111.1");
  assert.ok(Math.abs((separate.runs[4]!.x - single.width) * 12 - 1.2) < 0.001);
  for (let index = 0; index < 4; index++) {
    assert.ok(Math.abs(separate.runs[index + 4]!.x - separate.runs[4]!.x - single.runs[index]!.x) < 1e-9);
  }
  const split = docxMathBox(node("oMath", [run("11", property), run(".1", property)]));
  assert.ok(Math.abs(split.runs[1]!.x * 12 - 5.77734375) < 0.001, "the first run remains an integer token");
});

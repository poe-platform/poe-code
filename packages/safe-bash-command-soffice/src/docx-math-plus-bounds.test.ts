import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxMathBox } from "./docx-math.js";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDFs, reporting
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No native oracle.
const samples = JSON.parse(readFileSync(new URL("./fixtures/math-plus-bounds/origins.json", import.meta.url), "utf8")) as
  {name: string; text: string; origins: number[]}[];
for (const mode of ["command", "async", "sync"] as const)
for (const sample of samples)
it(`aligns binary plus with operand bounds without accumulated drift (${mode}, ${sample.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-plus-bounds/${sample.name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
    assert.equal(pdf.extractText("raw").trim(), sample.text);
    assert.ok(glyphs.every(glyph => glyph.fontSize === 12 && glyph.baselineY === glyphs[0]!.baselineY));
    for (let index = 0; index < glyphs.length; index++) {
      const origin = glyphs[index]!.matrix[4] - glyphs[0]!.matrix[4];
      assert.ok(Math.abs(origin - sample.origins[index]!) < 0.03,
        `glyph ${index} (${glyphs[index]!.unicode}): ${origin} vs ${sample.origins[index]}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally { await fs.destroy(); }
});

type MathElement = Parameters<typeof docxMathBox>[0];
const node = (localName: string, children: MathElement[] = [], text = ""): MathElement => ({localName, children, text, attributes: []});
const run = (text: string) => node("r", [node("t", [], text)]);
for (const text of ["1+1", "1+2", "2+1", "1+111", "11+11", Array(12).fill("1").join("+")])
it(`retains plus geometry across OMML run and transparent box boundaries (${text})`, () => {
  const tokens = text.split("+").flatMap((operand, index) => index ? [run("+"), run(operand)] : [run(operand)]);
  const expected = docxMathBox(node("oMath", [run(text)]));
  for (const children of [tokens, tokens.map(token => node("box", [node("e", [token])]))]) {
    const actual = docxMathBox(node("oMath", children));
    assert.equal(actual.runs.length, expected.runs.length);
    actual.runs.forEach((run, index) => assert.ok(Math.abs(run.x - expected.runs[index]!.x) < 1e-12));
    assert.ok(Math.abs(actual.width - expected.width) < 1e-12);
  }
});

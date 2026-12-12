import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string, properties = "") => `<m:r>${properties ? `<m:rPr>${properties}</m:rPr>` : ""}<m:t>${text}</m:t></m:r>`;
const archive = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const operator of ["+", "=", "/"])
for (const property of ["", "<m:nor/>", "<m:lit/>", '<m:lit m:val="0"/>'])
it(`uses math operator glyphs and spacing except in normal/literal runs (${mode}, ${operator}, ${property})`, async () => {
  const input = archive(run(`1${operator}2`, property)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
    assert.equal(pdf.extractText("raw").trim(), `1${operator}2`);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.length, 3);
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.baselineY === glyphs[0]!.baselineY));
    assert.equal(glyphs[0]!.fontName, "Times-Roman");
    assert.equal(glyphs[2]!.fontName, "Times-Roman");
    if (property === "<m:nor/>" || property === "<m:lit/>") {
      assert.equal(glyphs[1]!.fontName, "Times-Roman");
      assert.ok(Math.abs(glyphs[2]!.bbox[2] - glyphs[0]!.matrix[4] - (operator === "/" ? 15.336 : 18.768)) < 0.01);
    } else {
      // Actual @matbee/libreoffice-converter 2.7.2 WASM output, not a native oracle.
      const expected = PdfDocument.load(readFileSync(new URL(`./fixtures/${operator === "/" ? "math-slash/ordinary" : "math-operators/" + (operator === "+" ? "plus" : "equal")}-wasm.pdf`, import.meta.url)))
        .getPage(0).evaluateDisplayList().glyphs;
      assert.ok(glyphs[1]!.fontName.includes("OpenSymbol"), glyphs[1]!.fontName);
      for (let i = 1; i < 3; i++) assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] -
        (expected[i]!.matrix[4] - expected[0]!.matrix[4])) < 0.15, "operator and following operand match WASM placement");
      assert.ok(Math.abs(glyphs[1]!.bbox[2] - glyphs[1]!.bbox[0] - (expected[1]!.bbox[2] - expected[1]!.bbox[0])) < 0.05);
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const convert of [runSofficeCliSync, runSofficeCli])
it(`recognizes variable operands and unary signs across run boundaries (${convert.name})`, async () => {
  const expressions = [run("x+2"), run("x") + run("+") + run("2"), run("+2"), run("1=+2"),
    run("1=") + run("+") + run("2"), run("1+") + run("-2"), run("(-2)"), run("x+") + run("2", "<m:lit/>")];
  const results: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>["glyphs"][] = [];
  for (const expression of expressions) {
    const files = new Map([["/input.docx", archive(expression)]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    results.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs);
  }
  const placement = (glyphs: typeof results[number]) => glyphs.map(g => [g.unicode, g.fontName, g.matrix[4] - glyphs[0]!.matrix[4]]);
  assert.deepEqual(placement(results[0]!), placement(results[1]!));
  assert.deepEqual(placement(results[3]!), placement(results[4]!));
  assert.equal(results[0]![0]!.fontName, "Times-Italic");
  assert.ok(results[0]![1]!.fontName.includes("OpenSymbol"));
  assert.ok(results[2]![0]!.fontName.includes("OpenSymbol"));
  const binary = results[0]!, unary = results[2]!;
  assert.ok(binary[1]!.matrix[4] - binary[0]!.bbox[2] > 0.4, "binary plus has a left gap");
  const leading = unary[0]!.matrix[4];
  const digits = new Map([["/input.docx", archive(run("2"))]]);
  assert.equal((await convert(["--convert-to", "pdf", "/input.docx"], digits)).exitCode, 0);
  assert.equal(leading, PdfDocument.load(digits.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs[0]!.matrix[4], "unary plus has no binary left gap");
  assert.ok(Math.abs(unary[1]!.matrix[4] - unary[0]!.matrix[4] - (results[3]![3]!.matrix[4] - results[3]![2]!.matrix[4])) < 0.001);
  assert.ok(results[5]![2]!.fontName.includes("OpenSymbol"), "unary minus uses the mathematical minus glyph");
  assert.equal(results[5]![2]!.unicode, "-", "minus stays selectable as the source character");
  assert.equal(results[7]![2]!.fontName, "Times-Roman");
});

for (const convert of [runSofficeCliSync, runSofficeCli])
it(`preserves both minus characters and isolates script operand context (${convert.name})`, async () => {
  const equation = run("1-2−3") + '<m:sSup><m:e>' + run("x") + '</m:e><m:sup>' + run("+2") + '</m:sup></m:sSup>' + run("+4");
  const files = new Map([["/input.docx", archive(equation)]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "1-2−3x+2+4");
  assert.equal(pdf.extractText("raw").split(/\s+/).join(""), "1-2−3x+2+4");
  assert.ok(glyphs[1]!.fontName.includes("OpenSymbol") && glyphs[3]!.fontName.includes("OpenSymbol"));
  assert.ok(glyphs[6]!.fontSize < 12 && glyphs[6]!.baselineY > glyphs[5]!.baselineY);
  assert.ok(Math.abs(glyphs[7]!.matrix[4] - glyphs[6]!.matrix[4] - (7.0078125 + 0.8) * glyphs[6]!.fontSize / 12) < 0.01);
  assert.equal(glyphs[8]!.fontSize, 12);
  assert.equal(glyphs[8]!.baselineY, glyphs[0]!.baselineY);
});

for (const failure of ["output limit", "cancel publication", "text limit", "node limit", "depth limit"])
it(`preserves source and previous output for operator ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel operator publication"));
    return backing.publish!(...args);
  }};
  const input = archive(failure === "text limit" ? run("1+".repeat(2049)) : failure === "node limit" ? run("1+2").repeat(130)
    : failure === "depth limit" ? "<m:e>".repeat(17) + run("1+2") + "</m:e>".repeat(17) : run("1+2=3/4"));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else assert.equal((await convert()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

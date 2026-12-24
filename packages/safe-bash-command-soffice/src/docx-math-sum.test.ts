import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const properties = '<m:chr m:val="∑"/><m:limLoc m:val="undOvr"/>';
const sum = (settings = properties, operand = run("i")) => `<m:nary><m:naryPr>${settings}</m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("3")}</m:sup><m:e>${operand}</m:e></m:nary>`;
const document = (equation: string, prose = false) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `${prose ? '<w:r><w:t xml:space="preserve">Before </w:t></w:r>' : ""}<m:oMath>${equation}</m:oMath>${prose ? '<w:r><w:t xml:space="preserve"> after</w:t></w:r>' : ""}</w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "hidden", "lower hidden", "upper hidden", "nested"] as const)
it(`preserves summation hierarchy (${mode}, ${sample})`, async () => {
  const hideLower = sample === "hidden" || sample === "lower hidden", hideUpper = sample === "hidden" || sample === "upper hidden";
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-sum/math-sum.docx", import.meta.url)))
    : document(sum(properties + `<m:subHide m:val="${hideLower ? "on" : "off"}"/><m:supHide m:val="${hideUpper ? "true" : "false"}"/>`,
      sample === "nested" ? `<m:f><m:num>${run("x")}</m:num><m:den>${run("y")}</m:den></m:f>` : run("i")));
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
    const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `∑${hideLower ? "" : "i=1"}${hideUpper ? "" : "3"}${sample === "nested" ? "xy" : "i"}`);
    assert.ok(pdf.extractText("raw").includes("∑"), "sum remains searchable Unicode");
    const operator = glyphs[0]!, operand = glyphs.at(-1)!;
    assert.ok(operator.fontName.includes("OpenSymbol"), operator.fontName);
    assert.ok(operator.fontSize > 16 && operator.fontSize < 19, "large summation symbol");
    assert.ok(operand.bbox[0] > operator.bbox[2], "operand clears the sum");
    const limits = glyphs.filter(glyph => glyph.fontSize < 8);
    assert.ok(limits.every(glyph => Math.abs(glyph.fontSize - 7.2) < 0.001), "limits match WASM's 60% size");
    for (const limit of limits) assert.ok(limit.bbox[2] < operand.bbox[0], "limits stay in operator column");
    if (!hideLower) assert.ok(glyphs.find(glyph => glyph.unicode === "1")!.baselineY < operator.baselineY - 5);
    if (!hideUpper) assert.ok(glyphs.find(glyph => glyph.unicode === "3")!.baselineY > operator.baselineY + 12);
    if (sample === "reference") {
      // Supplied LibreOffice WASM: relative to operand, lower baseline -10.65pt,
      // upper +13.85pt, and sum -1.60pt. Ignore unrelated paragraph placement.
      assert.equal(operand.fontSize, 12);
      assert.ok(Math.abs(operator.baselineY - operand.baselineY + 1.6) < 1);
      assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "1")!.baselineY - operand.baselineY + 10.65) < 1);
      assert.ok(Math.abs(glyphs.find(glyph => glyph.unicode === "3")!.baselineY - operand.baselineY - 13.85) < 1);
    }
    if (sample === "nested") {
      assert.equal(display.paths.length, 1);
      assert.ok(glyphs.find(glyph => glyph.unicode === "x")!.baselineY > operand.baselineY + 6);
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const sample of ["math-sum", "hidden"])
it(`matches WASM summation ink, clearance and occupied box (${sample})`, async () => {
  const input = readFileSync(new URL(`./fixtures/math-sum/${sample}.docx`, import.meta.url));
  const files = new Map([["/input.docx", new Uint8Array(input)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const expected = PdfDocument.load(readFileSync(new URL(`./fixtures/math-sum/${sample === "hidden" ? "hidden-wasm" : "wasm"}.pdf`, import.meta.url)))
    .getPage(0).evaluateDisplayList().glyphs;
  for (const index of [0, actual.length - 1]) {
    const a = actual[index]!, e = expected[index]!;
    assert.equal(a.unicode, e.unicode);
    assert.equal(a.fontSize, e.fontSize);
    assert.ok(Math.abs(a.baselineY - e.baselineY) < 0.15, `baseline ${a.baselineY} vs ${e.baselineY}`);
    assert.ok(Math.abs(a.matrix[4] - e.matrix[4]) < 0.15, `x ${a.matrix[4]} vs ${e.matrix[4]}`);
  }
  assert.ok(actual[0]!.fontName.includes("OpenSymbol"));
  assert.ok(Math.abs(actual[0]!.bbox[2] - actual[0]!.bbox[0] - (expected[0]!.bbox[2] - expected[0]!.bbox[0])) < 0.05);
});

for (const operator of ["∑", "∏"])
for (const hidden of [false, true])
it(`keeps neighboring prose clear of ${operator} (hidden=${hidden})`, async () => {
  const equation = sum(properties.replace("∑", operator) + (hidden ? '<m:subHide/><m:supHide/>' : ""));
  const outputs = [];
  for (const prose of [false, true]) {
    const files = new Map([["/input.docx", document(equation, prose)]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    outputs.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs);
  }
  const plain = outputs[0]!, inline = outputs[1]!;
  assert.equal(inline.map(g => g.unicode).join(""), `Before ${operator}${hidden ? "i" : "i=13i"} after`);
  const start = inline.findIndex(g => g.unicode === operator), symbol = inline[start]!;
  for (const [index, glyph] of plain.entries()) {
    const next = inline[start + index]!;
    assert.equal(next.baselineY, glyph.baselineY);
    assert.ok(Math.abs(next.matrix[4] - symbol.matrix[4] - (glyph.matrix[4] - plain[0]!.matrix[4])) < 0.001);
  }
  // Blank advance and math ink use separate 0.1pt device and twip origins.
  assert.ok(inline[start - 1]!.bbox[2] - 0.15 <= symbol.bbox[0]);
  assert.ok(inline[start + plain.length]!.bbox[0] >= inline[start + plain.length - 1]!.bbox[2] - 1e-9);
  assert.equal(inline[0]!.baselineY, inline.at(-1)!.baselineY);
});

for (const operator of ["∑", "∏"])
for (const settings of [properties + '<m:subHide m:val="invalid"/>', properties + '<m:grow m:val="invalid"/>', '<m:chr m:val="⊕"/>', properties + '<m:chr m:val="∑"/>'].map(settings => settings.replaceAll("∑", operator)))
it(`rejects unsupported nary settings atomically (${operator}, ${settings})`, async () => {
  const input = document(sum(settings)), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const operator of ["∑", "∏"])
for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for ${operator} ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(sum(properties.replace("∑", operator))), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel sum publication"));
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

for (const operator of ["∑", "∏"])
it(`uses visible limit defaults when only ${operator} is specified`, async () => {
  const files = new Map([["/input.docx", document(sum(`<m:chr m:val="${operator}"/>`))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${operator}i=13i`);
  const symbol = glyphs[0]!, upper = glyphs.find(glyph => glyph.unicode === "3")!;
  assert.ok(Math.abs((upper.bbox[0] + upper.bbox[2]) - (symbol.bbox[0] + symbol.bbox[2])) < 2, "upper limit is centered over the operator");
});

for (const operator of ["∑", "∏"])
for (const operand of [run("x".repeat(4097)), run("x").repeat(130), '<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17)])
it(`retains formula bounds inside ${operator} (${operand.length} bytes)`, async () => {
  const input = document(sum(properties.replace("∑", operator), operand)), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

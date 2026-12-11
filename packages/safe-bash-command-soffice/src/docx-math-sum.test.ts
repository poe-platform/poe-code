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
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});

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

for (const settings of [properties + '<m:subHide m:val="invalid"/>', properties + '<m:grow m:val="1"/>', '<m:chr m:val="∏"/>', '<m:chr m:val="∫"/>', properties + '<m:chr m:val="∑"/>'])
it(`rejects unsupported summation settings atomically (${settings})`, async () => {
  const input = document(sum(settings)), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for summation ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(sum()), previous = Uint8Array.of(1, 2, 3);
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

it("uses visible limit defaults when only the summation character is specified", async () => {
  const files = new Map([["/input.docx", document(sum('<m:chr m:val="∑"/>'))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "∑i=13i");
  const symbol = glyphs[0]!, upper = glyphs.find(glyph => glyph.unicode === "3")!;
  assert.ok(Math.abs((upper.bbox[0] + upper.bbox[2]) - (symbol.bbox[0] + symbol.bbox[2])) < 2, "upper limit is centered over the sum");
});

for (const operand of [run("x".repeat(4097)), run("x").repeat(130), '<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17)])
it(`retains formula bounds inside a summation (${operand.length} bytes)`, async () => {
  const input = document(sum(properties, operand)), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

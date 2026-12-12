import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (numerator: string, denominator: string, type = "noBar") =>
  `<m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${numerator}</m:num><m:den>${denominator}</m:den></m:f>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>' +
  `<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Next line</w:t></w:r></w:p></w:body></w:document>')});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "wide numerator", "wide denominator", "nested", "bar"] as const)
// Both renderers cover every operand; the byte SDK retains the recorded reference.
if (mode !== "async" || sample === "reference")
it(`stacks fraction operands with the requested rule (${mode}, ${sample})`, async () => {
  const numeratorText = sample === "wide numerator" ? "12345" : sample === "nested" ? "15" : "5";
  const denominatorText = sample === "wide denominator" ? "67890" : sample === "nested" ? "26" : "2";
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-barless-fraction/input.docx", import.meta.url)))
    : document(fraction(sample === "nested" ? fraction(run("1"), run("5"), "bar") : run(numeratorText),
      sample === "nested" ? fraction(run("2"), run("6"), "bar") : run(denominatorText), sample === "bar" ? "bar" : "noBar"));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
    const text = numeratorText + denominatorText;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample === "reference" ? text : `Before ${text} afterNext line`, "no parentheses are introduced");
    assert.equal(display.paths.length, sample === "bar" ? 1 : sample === "nested" ? 2 : 0, "only explicitly requested fraction rules are drawn");
    const math = sample === "reference" ? glyphs : glyphs.slice(7, -15);
    const numerator = math.slice(0, numeratorText.length), denominator = math.slice(numeratorText.length);
    const center = (items: typeof glyphs) => (Math.min(...items.map(glyph => glyph.bbox[0])) + Math.max(...items.map(glyph => glyph.bbox[2]))) / 2;
    assert.ok(Math.abs(center(numerator) - center(denominator)) < 0.2, "different operand widths share a center");
    assert.ok(Math.min(...numerator.map(glyph => glyph.bbox[1])) > Math.max(...denominator.map(glyph => glyph.bbox[3])), "full operand bounds do not overlap");
    if (sample === "reference") {
      // Attached LibreOffice WASM: full-size 12pt operands, baselines 13.9pt apart, no paths.
      assert.ok(math.every(glyph => glyph.fontSize === 12));
      assert.ok(Math.abs(numerator[0]!.baselineY - denominator[0]!.baselineY - 13.9) < 0.2);
    } else {
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[0])) > glyphs[5]!.bbox[2]);
      assert.ok(Math.max(...math.map(glyph => glyph.bbox[2])) < glyphs.at(-14)!.bbox[0]);
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(-9).map(glyph => glyph.bbox[3])), "the stack reserves space above the next line");
      assert.equal(glyphs[0]!.baselineY, glyphs.at(-14)!.baselineY);
      if (sample === "bar") assert.ok(math.every(glyph => glyph.fontSize === 12), "ordinary fractions retain full-size operands");
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  fraction(run("5"), run("2"), "unsupported"),
  fraction(run("5"), run("2")).replace('<m:type m:val="noBar"/>', '<m:type m:val="noBar"><m:unknown/></m:type>'),
  fraction(run("5"), run("2")).replace("<m:den>", "<m:num>").replace("</m:den>", "</m:num>"),
  fraction(run("5".repeat(4097)), run("2")),
  fraction(run("5").repeat(130), run("2")),
  fraction('<m:e>'.repeat(17) + run("5") + '</m:e>'.repeat(17), run("2"))
]) it(`rejects malformed or excessive fractions atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for barless-fraction ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(fraction(run("5"), run("2"))), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel barless-fraction publication"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (numerator: string, type: string) =>
  `<m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${run(numerator)}</m:num><m:den>${run("2")}</m:den></m:f>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>' +
  `<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>` +
  '</w:body></w:document>')});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "wide", "bar"] as const)
it(`preserves linear fraction operands and baseline (${mode}, ${sample})`, async () => {
  const numerator = sample === "wide" ? "12345" : "1";
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-linear-fraction.docx", import.meta.url)))
    : document(fraction(numerator, sample === "bar" ? "bar" : "lin"));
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
    const text = `${numerator}${sample === "bar" ? "" : "/"}2`;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample === "reference" ? text : `Before ${text} after`);
    const math = sample === "reference" ? glyphs : glyphs.slice(7, -6);
    if (sample === "bar") {
      assert.equal(display.paths.length, 1, "bar fraction retains its division rule");
      assert.ok(math[0]!.baselineY > math[1]!.baselineY + 6, "bar fraction remains stacked");
    } else {
      assert.ok(pdf.extractText("raw").includes(text), "slash and operands remain searchable together");
      assert.equal(display.paths.length, 0, "linear fraction has no division rule");
      assert.ok(math.every(glyph => glyph.baselineY === math[0]!.baselineY && glyph.fontSize === 12), "operands and slash share a full-size baseline");
      for (let index = 1; index < math.length; index++) assert.ok(math[index]!.bbox[0] >= math[index - 1]!.bbox[2], "operands and slash do not overlap");
      if (sample === "reference") {
        // Attached LibreOffice WASM: numerator x=90, slash x=96.9, denominator x=101.3.
        assert.ok(Math.abs(math[1]!.matrix[4] - math[0]!.matrix[4] - 6.9) < 0.2);
        assert.ok(Math.abs(math[2]!.matrix[4] - math[0]!.matrix[4] - 11.3) < 0.3);
      } else {
        assert.ok(math[0]!.bbox[0] > glyphs[5]!.bbox[2], "fraction clears preceding prose");
        assert.ok(math.at(-1)!.bbox[2] < glyphs.at(-5)!.bbox[0], "wide numerator reserves room before following prose");
      }
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for linear fraction ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(fraction("12345", "lin")), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel fraction publication"));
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

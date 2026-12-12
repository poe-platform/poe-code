import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const prescripts = (lower = "6", upper = "14", properties = "") =>
  `<m:sPre>${properties}<m:sub>${run(lower)}</m:sub><m:sup>${run(upper)}</m:sup><m:e>${run("C")}</m:e></m:sPre>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>' +
  `<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Next line</w:t></w:r></w:p></w:body></w:document>')});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "wide lower", "wide upper", "empty properties"] as const)
it(`renders both scripts to the left of the base (${mode}, ${sample})`, async () => {
  const lower = sample === "wide lower" ? "123456" : "6", upper = sample === "wide upper" ? "1234567" : "14";
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-prescripts.docx", import.meta.url)))
    : document(prescripts(lower, upper, sample === "empty properties" ? "<m:sPrePr/>" : ""));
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
    const glyphs = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!)
      .getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample === "reference" ? `C${lower}${upper}` : `Before C${lower}${upper} afterNext line`);
    const math = sample === "reference" ? glyphs : glyphs.slice(7, -15);
    const base = math[0]!, sub = math.slice(1, 1 + lower.length), sup = math.slice(1 + lower.length);
    assert.equal(base.fontSize, 12, "base retains independent equation size");
    assert.ok([...sub, ...sup].every(glyph => Math.abs(glyph.fontSize - 7.2) < 0.001), "scripts use the reference's 60% size");
    assert.ok([...sub, ...sup].every(glyph => glyph.bbox[2] < base.bbox[0]), "both scripts clear the base on its left");
    assert.ok(sub.every(glyph => glyph.baselineY < base.baselineY), "lower script is below the base baseline");
    assert.ok(sup.every(glyph => glyph.baselineY > base.baselineY), "upper script is above the base baseline");
    assert.ok(Math.min(...sup.map(glyph => glyph.bbox[1])) > Math.max(...sub.map(glyph => glyph.bbox[3])), "scripts do not overlap vertically");
    assert.ok(Math.abs(sub.at(-1)!.bbox[2] - sup.at(-1)!.bbox[2]) < 0.2, "different widths align at their right edges");
    if (sample === "reference") {
      // Attached LibreOffice WASM: C at x=97.5; 6 at x=93.7, y=-2.8; 14 at x=90, y=6 (relative baselines).
      assert.ok(Math.abs(base.matrix[4] - sup[0]!.matrix[4] - 7.5) < 0.06);
      assert.ok(Math.abs(base.matrix[4] - sub[0]!.matrix[4] - 3.8) < 0.06);
      assert.ok(Math.abs(sup[0]!.baselineY - base.baselineY - 6) < 0.15);
      assert.ok(Math.abs(base.baselineY - sub[0]!.baselineY - 2.8) < 0.15);
    } else {
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[0])) > glyphs[5]!.bbox[2], "scripts clear preceding prose");
      assert.ok(Math.max(...math.map(glyph => glyph.bbox[2])) < glyphs.at(-14)!.bbox[0], "base clears following prose");
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(-9).map(glyph => glyph.bbox[3])), "scripts reserve line space");
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  '<m:sPre><m:sub/><m:e>' + run("C") + '</m:e></m:sPre>',
  '<m:sPre><m:e>' + run("C") + '</m:e><m:sub/><m:sup/></m:sPre>',
  prescripts("6", "14", '<m:sPrePr><m:unknown/></m:sPrePr>'),
  prescripts("6".repeat(4097)),
  '<m:sPre><m:sub>' + run("6").repeat(130) + '</m:sub><m:sup/><m:e/></m:sPre>',
  '<m:sPre><m:sub>' + '<m:e>'.repeat(17) + run("6") + '</m:e>'.repeat(17) + '</m:sub><m:sup/><m:e/></m:sPre>'
]) it(`rejects unsupported or excessive prescripts atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for prescript ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(prescripts()), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel prescript publication"));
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

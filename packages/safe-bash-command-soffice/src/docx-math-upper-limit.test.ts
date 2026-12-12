import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const upper = (limit = run("n"), base = run("x"), properties = "") =>
  `<m:limUpp>${properties}<m:e>${base}</m:e><m:lim>${limit}</m:lim></m:limUpp>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>' +
  `<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Next line</w:t></w:r></w:p></w:body></w:document>')});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "wide", "tall", "empty properties"] as const)
it(`centers an upper limit above its base (${mode}, ${sample})`, async () => {
  const limit = sample === "wide" ? "n+12345" : "n";
  const base = sample === "tall" ? `<m:f><m:num>${run("x")}</m:num><m:den>${run("y")}</m:den></m:f>` : run("x");
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-upper-limit/input.docx", import.meta.url)))
    : document(upper(run(limit), base, sample === "empty properties" ? "<m:limUppPr/>" : ""));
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
    const text = (sample === "tall" ? "xy" : "x") + limit;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample === "reference" ? text : `Before ${text} afterNext line`);
    const math = sample === "reference" ? glyphs : glyphs.slice(7, -15);
    const operand = math.slice(0, sample === "tall" ? 2 : 1), limits = math.slice(operand.length);
    assert.ok(limits.every(glyph => Math.abs(glyph.fontSize - 7.2) < 0.001), "limit uses the reference's 60% size");
    const center = (items: typeof glyphs) => (Math.min(...items.map(glyph => glyph.bbox[0])) + Math.max(...items.map(glyph => glyph.bbox[2]))) / 2;
    assert.ok(Math.abs(center(operand) - center(limits)) < 0.4, "limit shares the base's center, not its right edge");
    assert.ok(Math.min(...limits.map(glyph => glyph.bbox[1])) >= Math.max(...operand.map(glyph => glyph.bbox[3])), "limit clears even a tall base");
    if (sample === "reference") {
      // Attached LibreOffice WASM: 12pt x, 7.2pt n, limit baseline 12.3pt higher.
      assert.equal(operand[0]!.fontSize, 12);
      assert.ok(Math.abs(limits[0]!.baselineY - operand[0]!.baselineY - 12.3) < 0.15);
      assert.ok(Math.abs(limits[0]!.matrix[4] - operand[0]!.matrix[4] - 0.75) < 0.2);
    } else {
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[0])) > glyphs[5]!.bbox[2], "formula clears preceding prose");
      assert.ok(Math.max(...math.map(glyph => glyph.bbox[2])) < glyphs.at(-14)!.bbox[0], "wide limit clears following prose");
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(-9).map(glyph => glyph.bbox[3])), "ascent and descent reserve line space");
      assert.equal(glyphs[0]!.baselineY, glyphs.at(-14)!.baselineY, "surrounding prose shares its baseline");
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  '<m:limUpp><m:e>' + run("x") + '</m:e></m:limUpp>',
  upper(run("n"), run("x"), '<m:limUppPr><m:unknown/></m:limUppPr>'),
  '<m:limUpp><m:lim>' + run("n") + '</m:lim><m:e>' + run("x") + '</m:e></m:limUpp>',
  upper(run("n".repeat(4097))),
  upper(run("n").repeat(130)),
  upper('<m:e>'.repeat(17) + run("n") + '</m:e>'.repeat(17))
]) it(`rejects unsupported or excessive upper-limit content atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves source and destination for upper-limit ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(upper()), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel upper-limit publication"));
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

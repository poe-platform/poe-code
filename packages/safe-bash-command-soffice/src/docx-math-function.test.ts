import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const func = (name: string, argument: string) => `<m:func><m:funcPr/><m:fName>${run(name)}</m:fName><m:e>${argument}</m:e></m:func>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "cos", "fraction"] as const)
it(`preserves upright function names and argument layout (${mode}, ${sample})`, async () => {
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-function/input.docx", import.meta.url)))
    : document(func("cos", sample === "cos" ? run("x") : `<m:f><m:num>${run("x")}</m:num><m:den>${run("y")}</m:den></m:f>`));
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
    assert.equal(glyphs.map(g => g.unicode).join(""), sample === "reference" ? "sin30" : sample === "cos" ? "cosx" : "cosxy");
    assert.ok(glyphs.slice(0, 3).every(g => !g.fontName.includes("Italic") && g.fontSize === 12));
    assert.ok(glyphs[3]!.matrix[4] > glyphs[2]!.bbox[2], "argument clears the function name");
    if (sample === "reference") {
      // Actual pinned LibreOffice WASM: sin starts at 90.15pt, 30 at 105.9pt.
      assert.ok(Math.abs(glyphs[3]!.matrix[4] - glyphs[0]!.matrix[4] - 15.75) < 0.2);
      assert.equal(glyphs[3]!.baselineY, glyphs[0]!.baselineY);
    } else {
      assert.ok(glyphs.slice(3).every(g => g.fontName.includes("Italic")), "function styling does not leak into variables");
      if (sample === "fraction") {
        assert.equal(display.paths.length, 1);
        assert.ok(glyphs[3]!.baselineY > glyphs[4]!.baselineY + 6);
      }
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  func("sin", run("x".repeat(4097))), func("sin", run("x").repeat(130)),
  func("sin", '<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17)),
  '<m:func><m:e>' + run("x") + '</m:e></m:func>',
  '<m:func><m:funcPr><m:unknown/></m:funcPr><m:fName>' + run("sin") + '</m:fName><m:e>' + run("x") + '</m:e></m:func>'
])
it(`rejects malformed or over-budget functions atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves function source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(func("sin", run("30"))), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel function publication"));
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

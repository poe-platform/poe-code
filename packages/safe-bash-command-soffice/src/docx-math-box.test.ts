import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const box = (operand: string, properties = false) => `<m:box>${properties ? "<m:boxPr/>" : ""}<m:e>${operand}</m:e></m:box>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "variable", "fraction"] as const)
it(`preserves transparent box content and geometry (${mode}, ${sample})`, async () => {
  const operand = sample === "fraction" ? `<m:f><m:num>${run("x")}</m:num><m:den>${run("y")}</m:den></m:f>` : run("x");
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-box.docx", import.meta.url)))
    : document(box(operand, true));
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
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), sample === "fraction" ? "xy" : "x");
    assert.equal(display.paths.length, sample === "fraction" ? 1 : 0, "no box border is painted");
    if (sample !== "reference") {
      const plain = new Map([["/input.docx", document(operand)]]);
      const plainResult = mode === "sync" ? runSofficeCliSync(args, plain) : await runSofficeCli(args, plain);
      assert.equal(plainResult.exitCode, 0);
      assert.deepEqual(display, PdfDocument.load(plain.get("/input.pdf")!).getPage(0).evaluateDisplayList());
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  box(run("x".repeat(4097))), box(run("x").repeat(130)),
  box('<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17)),
  '<m:box/>', '<m:box>' + run("x") + '</m:box>',
  '<m:box><m:e/><m:e/></m:box>',
  box('<m:unknown>' + run("x") + '</m:unknown>'),
  '<m:box><m:boxPr><m:unknown/></m:boxPr><m:e>' + run("x") + '</m:e></m:box>'
])
it(`rejects malformed or over-budget boxes atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves box source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(box(run("x"))), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel box publication"));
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

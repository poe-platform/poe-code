import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const lower = (base: string, limit: string) => `<m:limLow><m:limLowPr/><m:e>${base}</m:e><m:lim>${limit}</m:lim></m:limLow>`;
const document = (equation: string, inline = false) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `${inline ? "<w:r><w:t>A</w:t></w:r>" : ""}<m:oMath>${equation}</m:oMath>${inline ? "<w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>Z</w:t></w:r>" : ""}</w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const sample of ["reference", "wide inline"] as const)
it(`centers a smaller lower limit and reserves its bounds (${mode}, ${sample})`, async () => {
  const input = sample === "reference" ? new Uint8Array(readFileSync(new URL("./fixtures/math-lower-limit.docx", import.meta.url)))
    : document(lower(run("x"), run("n=123456")), true);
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
    const glyphs = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), sample === "reference" ? "xn=0" : "Axn=123456BZ");
    const base = glyphs.find(g => g.unicode === "x")!, limit = glyphs.filter(g => g.fontSize < 8);
    assert.equal(base.fontSize, 12);
    assert.ok(limit.length >= 3);
    assert.ok(limit.every(g => Math.abs(g.fontSize - 7.2) < 0.001));
    // Actual pinned WASM: x at y=82.75pt, n=0 at y=91.75pt (top-down).
    assert.ok(limit.every(g => Math.abs(base.baselineY - g.baselineY - 9) < 0.2));
    assert.ok(Math.abs(base.bbox[0] + base.bbox[2] - limit[0]!.bbox[0] - limit.at(-1)!.bbox[2]) < 1);
    assert.ok(limit[0]!.bbox[0] < base.bbox[0] && limit.at(-1)!.bbox[2] > base.bbox[2]);
    if (sample === "wide inline") {
      const before = glyphs[0]!, after = glyphs.find(g => g.unicode === "B")!, next = glyphs.at(-1)!;
      assert.ok(before.bbox[2] <= limit[0]!.bbox[0]);
      assert.ok(after.bbox[0] >= limit.at(-1)!.bbox[2]);
      assert.equal(before.baselineY, after.baselineY);
      assert.ok(next.bbox[3] < Math.min(...limit.map(g => g.bbox[1])), "next line clears the occupied descent");
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const equation of [
  lower(run("x"), run("x".repeat(4097))), lower(run("x"), run("x").repeat(130)),
  lower(run("x"), '<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17)),
  '<m:limLow><m:e>' + run("x") + '</m:e></m:limLow>',
  '<m:limLow><m:limLowPr><m:unknown/></m:limLowPr><m:e>' + run("x") + '</m:e><m:lim>' + run("n") + '</m:lim></m:limLow>'
])
it(`rejects malformed or over-budget lower limits atomically (${equation.length} bytes)`, async () => {
  const input = document(equation), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves lower limit source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(lower(run("x"), run("30"))), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel lower limit publication"));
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

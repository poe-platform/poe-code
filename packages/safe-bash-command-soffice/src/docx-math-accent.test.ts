import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const document = (operand: string, accent = "&#770;") => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath><m:acc><m:accPr><m:chr m:val="${accent}"/></m:accPr><m:e><m:r><m:t>${operand}</m:t></m:r></m:e></m:acc></m:oMath></w:p></w:body></w:document>`)});

for (const mode of ["sync", "async", "command"] as const)
for (const operand of ["x", "xyz"])
it(`centers a distinct circumflex above ${operand} (${mode})`, async () => {
  const input = operand === "x" ? new Uint8Array(readFileSync(new URL("./fixtures/math-accent-hat.docx", import.meta.url))) : document(operand);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const base = glyphs.filter(g => operand.includes(g.unicode)), hat = glyphs.find(g => g.unicode === "^")!;
    assert.equal(base.map(g => g.unicode).join(""), operand);
    assert.ok(hat, "accent is separately painted");
    assert.equal(glyphs.length, operand.length + 1);
    const left = base[0]!.matrix[4], right = base.at(-1)!.matrix[4] + base.at(-1)!.advanceWidth;
    assert.ok(Math.abs((hat.matrix[4] + hat.advanceWidth / 2) - (left + right) / 2) < 0.1, "hat is centered on operand advance");
    const hatBottom = Math.min(...hat.outline!.segments.flatMap(segment => "y" in segment ? [segment.y] : []));
    const operandTop = Math.max(...base.flatMap(g => g.outline!.segments.flatMap(segment => "y" in segment ? [segment.y] : [])));
    assert.ok(hatBottom > operandTop, "hat ink clears the operand");
    assert.ok(hatBottom - operandTop < 3, "hat stays close to operand");
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), operand + "\u0302");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

it("rejects other accents without replacing output", async () => {
  const input = document("x", "&#771;"), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"));
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves the accent source and existing PDF on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("xyz"), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel accent publication"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await backing.destroy(); }
});

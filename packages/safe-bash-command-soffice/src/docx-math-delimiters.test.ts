import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = `<m:f><m:num>${run("1+2")}</m:num><m:den>${run("3")}</m:den></m:f>`;
const document = (operand: string, properties = "") => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath><m:d>${properties}<m:e>${operand}</m:e></m:d></m:oMath></w:p></w:body></w:document>`)});

for (const mode of ["sync", "async", "command"] as const)
for (const variant of ["supplied", "default", "fraction"] as const)
it(`encloses the complete delimiter operand (${mode}, ${variant})`, async () => {
  const input = variant === "supplied" ? new Uint8Array(readFileSync(new URL("./fixtures/math-delimiters.docx", import.meta.url))) : document(variant === "fraction" ? fraction : run("1+2"));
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
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), variant === "fraction" ? "(1+23)" : "(1+2)");
    const left = glyphs[0]!, right = glyphs.at(-1)!, operand = glyphs.slice(1, -1);
    for (const bracket of [left, right]) {
      assert.ok(bracket.bbox[1] < Math.min(...operand.map(g => g.bbox[1])), "parenthesis extends below the full operand");
      assert.ok(bracket.bbox[3] > Math.max(...operand.map(g => g.bbox[3])), "parenthesis extends above the full operand");
    }
    assert.ok(left.bbox[2] < Math.min(...operand.map(g => g.bbox[0])));
    assert.ok(right.bbox[0] > Math.max(...operand.map(g => g.bbox[2])));
    assert.equal(paths.length, variant === "fraction" ? 1 : 0);
    if (variant === "fraction") assert.ok(left.fontSize > operand[0]!.fontSize * 1.5, "tall operand grows parentheses");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

it("rejects unsupported delimiter styles without replacing output", async () => {
  const input = document(run("1+2"), '<m:dPr><m:begChr m:val="["/></m:dPr>'), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"));
  assert.deepEqual(files.get("/input.pdf"), previous);
});

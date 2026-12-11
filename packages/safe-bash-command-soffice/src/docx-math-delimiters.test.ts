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
    const ink = glyphs.map(glyph => {
      const points = glyph.outline!.segments.filter(point => "x" in point);
      return [Math.min(...points.map(point => point.x)), Math.min(...points.map(point => point.y)),
        Math.max(...points.map(point => point.x)), Math.max(...points.map(point => point.y))];
    });
    if (variant === "supplied") {
      // Independent Matbee 2.7.2 LibreOffice WASM reference, in PDF points.
      assert.ok(Math.abs(operand[0]!.bbox[0] - 93.1) < 0.5, "compact opening delimiter advance");
      assert.ok(Math.abs(792 - operand[0]!.baselineY - 83.5) < 0.5, "delimiter preserves the operand baseline");
      assert.ok(Math.abs(ink[0]![1]! - 705.849) < 0.3, "opening ink bottom matches WASM");
      assert.ok(Math.abs(ink[0]![3]! - 719.362) < 0.3, "opening ink top matches WASM");
    }
    const operandBottom = Math.min(...ink.slice(1, -1).map(bounds => bounds[1]!));
    const operandTop = Math.max(...ink.slice(1, -1).map(bounds => bounds[3]!));
    for (const bounds of [ink[0]!, ink.at(-1)!]) {
      assert.ok(bounds[1]! < operandBottom && bounds[3]! > operandTop, "visible bracket encloses operand ink");
      if (variant !== "fraction") {
        assert.ok(Math.abs(bounds[3]! - bounds[1]! - 13.513) < 0.3, "ordinary bracket ink height matches WASM");
        assert.ok(Math.abs(bounds[2]! - bounds[0]! - 1.165) < 0.2, "ordinary bracket ink width matches WASM");
      } else {
        // WASM's tall fraction: 30.10pt brackets around 23.16pt operand ink.
        const ratio = (bounds[3]! - bounds[1]!) / (operandTop - operandBottom);
        assert.ok(ratio > 1.2 && ratio < 1.4, "fraction enclosure follows WASM proportions");
        assert.ok(Math.abs(bounds[2]! - bounds[0]! - 2.399) < 0.3, "tall bracket remains narrow");
      }
    }
    for (const bracket of [left, right]) {
      assert.ok(bracket.bbox[1] < Math.min(...operand.map(g => g.bbox[1])), "parenthesis extends below the full operand");
      assert.ok(bracket.bbox[3] > Math.max(...operand.map(g => g.bbox[3])), "parenthesis extends above the full operand");
    }
    assert.ok(left.bbox[2] < Math.min(...operand.map(g => g.bbox[0])));
    assert.ok(right.bbox[0] > Math.max(...operand.map(g => g.bbox[2])));
    assert.equal(paths.length, variant === "fraction" ? 1 : 0);
    if (variant === "fraction") {
      assert.ok(left.bbox[3] - left.bbox[1] > 24, "tall operand grows parentheses vertically");
      assert.ok(left.advanceWidth < 4.5, "tall parentheses retain a bounded width");
    }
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

import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

for (const mode of ["sync", "async", "command"] as const) {
  const convert = async (input: Uint8Array, signal = new AbortController().signal) => {
    const original = input.slice(), sentinel = new TextEncoder().encode("existing output");
    const files = new Map([["/doc.docx", input], ["/doc.pdf", sentinel]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input);
    await writeFuseFile(fs, "/doc.pdf", sentinel);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, sentinel, "failed conversion must preserve existing output");
    return { ...result, output, stderr: "stderr" in result ? result.stderr : stderr };
  };

  for (const [properties, firstProperties, expected, pages] of [
    ["", "", [709.3, 695.85, 682.4, 668.95], 1],
    ['<w:spacing/>', "", [709.3, 695.85, 682.4, 668.95], 1],
    ['<w:spacing w:before="0" w:after="0"/>', "", [709.3, 695.85, 682.4, 668.95], 1],
    ['<w:spacing w:before="720"/>', "", [709.3, 659.85, 646.4, 632.95], 1],
    ['<w:spacing w:after="720"/>', "", [709.3, 695.85, 682.4, 632.95], 1],
    ['<w:spacing w:before="720" w:after="720"/>', "", [709.3, 659.85, 646.4, 596.95], 1],
    ['<w:spacing w:before="720"/>', '<w:spacing w:after="480"/>', [709.3, 659.85, 646.4, 632.95], 1],
    ['<w:spacing w:before="480"/>', '<w:spacing w:after="720"/>', [709.3, 659.85, 646.4, 632.95], 1],
    ['<w:spacing w:before="101" w:after="1"/>', "", [709.3, 690.8, 677.35, 663.85], 1],
    ['<w:pageBreakBefore/>', "", [709.3, 709.3, 695.85, 682.4], 2],
    ['<w:pageBreakBefore/><w:spacing w:before="720"/>', "", [709.3, 673.3, 659.85, 646.4], 2]
  ] as const) if (mode !== "command" || properties === '<w:spacing w:before="720" w:after="720"/>') it(`preserves DOCX paragraph spacing and line positions (${mode}, ${properties}, previous=${firstProperties})`, async () => {
    const input = document(paragraph("Anchor before", firstProperties) + paragraph('Target paragraph</w:t><w:br/><w:t>Continuation line', properties) + paragraph("Anchor after"));
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, pages);
    const lines: {text: string; baselineY: number; x: number}[] = [];
    for (let page = 0; page < pdf.pageCount; page++) {
      let line: (typeof lines)[number] | undefined;
      for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
        if (!line || glyph.baselineY !== line.baselineY) {
          line = {text: "", baselineY: glyph.baselineY, x: glyph.matrix[4]}; lines.push(line);
        }
        line.text += glyph.unicode;
      }
    }
    assert.deepEqual(lines.map(line => line.text), ["Anchor before", "Target paragraph", "Continuation line", "Anchor after"]);
    for (const [index, line] of lines.entries()) {
      assert.ok(Math.abs(line.baselineY - expected[index]!) < 0.001, `${line.text}: ${line.baselineY} != ${expected[index]}`);
      assert.equal(line.x, 72.1);
    }
  });

  if (mode !== "command") for (const properties of ['<w:spacing w:before="720"/>', '<w:spacing w:after="720"/>']) it(`paginates paragraph spacing without changing internal lines (${mode}, ${properties})`, async () => {
    const result = await convert(document(paragraph("Filler").repeat(50) + paragraph('Target</w:t><w:br/><w:t>Continuation', properties) + paragraph("Last")));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    const text = Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).join("");
    assert.equal(text, "Filler".repeat(50) + "TargetContinuationLast");
  });

  for (const value of ["-1", "NaN", "Infinity", "1.5", "9007199254740992", ""]) it(`rejects invalid paragraph spacing atomically (${mode}, ${value})`, async () => {
    const result = await convert(document(paragraph("Before") + paragraph("Target", `<w:spacing w:before="${value}"/>`)));
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /DOCX paragraph spacing/);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves spaced DOCX source and output on ${failure}`, async () => {
  const input = document(paragraph("Target", '<w:spacing w:before="720" w:after="720"/>')), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

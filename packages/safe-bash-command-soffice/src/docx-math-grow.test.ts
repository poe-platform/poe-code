import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const integral = (settings = '<m:chr m:val="∫"/>', operand = run("i")) =>
  `<m:nary><m:naryPr>${settings}</m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("3")}</m:sup><m:e>${operand}</m:e></m:nary>`;
const document = (equation: string, prose = false) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `${prose ? '<w:r><w:t xml:space="preserve">Before </w:t></w:r>' : ""}<m:oMath>${equation}</m:oMath>${prose ? '<w:r><w:t xml:space="preserve"> after</w:t></w:r>' : ""}</w:p></w:body></w:document>`)});

// The measured WASM integral ignores grow; compare complete glyph geometry.
for (const hideLower of [false, true]) for (const hideUpper of [false, true])
it(`ignores nary grow without changing limits (lower=${hideLower}, upper=${hideUpper})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const outputs = [];
    for (const grow of ["", '<m:grow m:val="1"/>', '<m:grow m:val="0"/>', '<m:grow m:val="true"/>', '<m:grow m:val="false"/>', '<m:grow m:val="on"/>', '<m:grow m:val="off"/>', "<m:grow/>"]) {
      const input = document(integral(`<m:chr m:val="∫"/><m:subHide m:val="${hideLower}"/><m:supHide m:val="${hideUpper}"/>${grow}`), true);
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), `Before ∫${hideLower ? "" : "i=1"}${hideUpper ? "" : "3"}i after`);
      outputs.push(glyphs);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    }
    for (const glyphs of outputs.slice(1)) assert.deepEqual(glyphs, outputs[0]);
  } finally { await fs.destroy(); }
});

for (const failure of ["output limit", "cancel publication", "text budget", "node budget", "depth budget", "unsupported operator", "duplicate property", "invalid hide", "invalid placement", "missing placement", "duplicate placement", "missing operand", "invalid grow", "duplicate grow"])
it(`keeps integral source and output atomic for ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel integral publication"));
    return backing.publish!(...args);
  }};
  const settings = failure === "invalid grow" ? '<m:grow m:val="invalid"/>'
    : failure === "duplicate grow" ? '<m:grow/><m:grow/>' : '<m:grow m:val="1"/>' + (failure === "unsupported operator" ? '<m:chr m:val="⊕"/>'
    : failure === "duplicate property" ? '<m:chr m:val="∫"/><m:chr m:val="∫"/>'
    : failure === "invalid hide" ? '<m:subHide m:val="invalid"/>'
    : failure === "invalid placement" ? '<m:limLoc m:val="invalid"/>'
    : failure === "missing placement" ? '<m:limLoc/>'
    : failure === "duplicate placement" ? '<m:limLoc m:val="undOvr"/><m:limLoc m:val="subSup"/>' : '');
  const operand = failure === "text budget" ? run("x".repeat(4097)) : failure === "node budget" ? run("x").repeat(130)
    : failure === "depth budget" ? '<m:e>'.repeat(17) + run("x") + '</m:e>'.repeat(17) : run("i");
  const input = document(failure === "missing operand" ? '<m:nary><m:naryPr/></m:nary>' : integral(settings, operand));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const execute = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(execute);
    else {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(stderr.includes("Unsupported DOCX equation"), stderr);
      if (failure.endsWith("budget")) assert.ok(stderr.includes("exceeds"), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

for (const sample of ["math-nary-grow-true", "math-nary-grow-false"])
it(`matches supplied WASM integral geometry through the command (${sample})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-integral/${sample}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    const actual = pdf.getPage(0).evaluateDisplayList().glyphs;
    const expected = PdfDocument.load(readFileSync(new URL("./fixtures/math-integral/visible-wasm.pdf", import.meta.url)))
      .getPage(0).evaluateDisplayList().glyphs;
    assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.unicode).join(""));
    assert.ok(pdf.extractText("raw").includes("∫"), "integral is selectable Unicode");
    assert.ok(actual[0]!.fontName.includes("OpenSymbol"));
    for (const [index, glyph] of actual.entries()) {
      const reference = expected[index]!;
      assert.ok(Math.abs(glyph.fontSize - reference.fontSize) < 0.001);
      assert.ok(Math.abs(glyph.matrix[4] - reference.matrix[4]) < 0.2, `${glyph.unicode} x: ${glyph.matrix[4]} vs ${reference.matrix[4]}`);
      assert.ok(Math.abs(glyph.baselineY - reference.baselineY) < 0.2, `${glyph.unicode} baseline: ${glyph.baselineY} vs ${reference.baselineY}`);
    }
    const outline = actual[0]!.outline!.segments, target = expected[0]!.outline!.segments;
    assert.equal(outline.length, target.length);
    for (const [index, point] of outline.entries()) {
      const other = target[index]!;
      for (const [key, value] of Object.entries(point)) {
        const reference = other[key as keyof typeof other];
        if (typeof value === "number") assert.ok(typeof reference === "number" && Math.abs(value - reference) < 0.2, `integral outline ${key}`);
        else assert.equal(value, reference);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

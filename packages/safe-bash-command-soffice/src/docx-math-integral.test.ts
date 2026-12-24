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

// The supplied LibreOffice WASM output with naryPr omitted has the same text
// and display list as visible-wasm.pdf, including the integral outline and limits.
for (const sample of ["math-integral", "math-integral-hidden", "math-nary-default", "math-nary-no-properties", "math-nary-double", "math-nary-side-limits", "math-nary-triple-contour", "math-nary-contour"])
it(`matches supplied WASM integral geometry through the command (${sample})`, async () => {
  const directory = sample === "math-nary-triple-contour" ? "math-triple-contour-integral" : sample === "math-nary-contour" ? "math-contour-integral" : sample === "math-nary-double" ? "math-double-integral" : "math-integral";
  const operator = sample === "math-nary-triple-contour" ? "∰" : sample === "math-nary-contour" ? "∮" : sample === "math-nary-double" ? "∬" : "∫";
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${sample}.docx`, import.meta.url)));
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
    const expected = PdfDocument.load(readFileSync(new URL(`./fixtures/${directory}/${sample.endsWith("hidden") ? "hidden" : "visible"}-wasm.pdf`, import.meta.url)))
      .getPage(0).evaluateDisplayList().glyphs;
    assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.unicode).join(""));
    assert.ok(pdf.extractText("raw").includes(operator), "integral is selectable Unicode");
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

for (const operator of ["∫", "∬", "∰", "∮"])
for (const hideLower of [false, true]) for (const hideUpper of [false, true])
it(`keeps ${operator} limits and neighboring prose clear (lower=${hideLower}, upper=${hideUpper})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const outputs = [];
    for (const prose of [false, true]) {
      await writeFuseFile(fs, "/input.docx", document(integral(`<m:chr m:val="${operator}"/><m:subHide m:val="${hideLower ? "on" : "off"}"/><m:supHide m:val="${hideUpper ? "true" : "false"}"/>`), prose));
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      outputs.push(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs);
    }
    const plain = outputs[0]!, inline = outputs[1]!, start = inline.findIndex(g => g.unicode === operator);
    assert.equal(inline.map(g => g.unicode).join(""), `Before ${operator}${hideLower ? "" : "i=1"}${hideUpper ? "" : "3"}i after`);
    for (const [index, glyph] of plain.entries()) {
      const next = inline[start + index]!;
      assert.equal(next.baselineY, glyph.baselineY);
      assert.ok(Math.abs(next.matrix[4] - inline[start]!.matrix[4] - (glyph.matrix[4] - plain[0]!.matrix[4])) < 0.001);
    }
    // Blank advance and math ink use separate 0.1pt device and twip origins.
    assert.ok(inline[start - 1]!.bbox[2] - 0.15 <= Math.min(...inline.slice(start, start + plain.length).map(g => g.bbox[0])));
    assert.ok(inline[start + plain.length]!.bbox[0] + 0.001 >= Math.max(...inline.slice(start, start + plain.length).map(g => g.bbox[2])));
    assert.equal(inline[0]!.baselineY, inline.at(-1)!.baselineY);
    const operand = plain.at(-1)!;
    assert.ok(plain.slice(0, -1).every(glyph => glyph.bbox[2] < operand.bbox[0]), "operand clears the operator and limits");
    // Embedded serif font-wide boxes include unused ascenders. Check the
    // painted limit and operator outlines for visible clearance.
    const inkY = (glyph: typeof operand) => glyph.outline!.segments.flatMap(point => "y" in point ? [point.y] : []);
    if (!hideLower) assert.ok(Math.max(...inkY(plain.find(glyph => glyph.unicode === "1")!)) < Math.min(...inkY(plain[0]!)), "lower limit clears the integral");
    if (!hideUpper) assert.ok(Math.min(...inkY(plain.find(glyph => glyph.unicode === "3")!)) > Math.max(...inkY(plain[0]!)), "upper limit clears the integral");
    assert.ok(plain.at(-1)!.bbox[0] > plain[0]!.bbox[2], "operand remains separated from the integral");
  } finally { await fs.destroy(); }
});

for (const operator of ["∫", "∬", "∰", "∮"])
for (const failure of ["output limit", "cancel publication", "text budget", "node budget", "depth budget", "unsupported operator", "duplicate property", "invalid hide", "invalid placement", "missing placement", "duplicate placement", "missing operand"])
it(`keeps ${operator} source and output atomic for ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel integral publication"));
    return backing.publish!(...args);
  }};
  const settings = failure === "unsupported operator" ? '<m:chr m:val="⊕"/>'
    : failure === "duplicate property" ? `<m:chr m:val="${operator}"/><m:chr m:val="${operator}"/>`
    : failure === "invalid hide" ? '<m:subHide m:val="invalid"/>'
    : failure === "invalid placement" ? '<m:limLoc m:val="invalid"/>'
    : failure === "missing placement" ? '<m:limLoc/>'
    : failure === "duplicate placement" ? '<m:limLoc m:val="undOvr"/><m:limLoc m:val="subSup"/>' : `<m:chr m:val="${operator}"/>`;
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

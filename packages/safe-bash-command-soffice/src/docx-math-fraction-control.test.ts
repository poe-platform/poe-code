import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const control = '<m:ctrlPr><w:rPr><w:sz w:val="48"/></w:rPr></m:ctrlPr>';
const fraction = (properties: string, numerator = "1") => `<m:f><m:fPr>${properties}</m:fPr><m:num><m:r><m:t>${numerator}</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});

it("converts supplied fraction controls with the same 12pt layout as the plain fraction and WASM", async () => {
  const fs = createMemoryFuseFileSystem(), displays = [];
  try {
    for (const name of ["plain", "ctrl24", "paragraph24"]) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-fraction-control-size/${name}.docx`, import.meta.url)));
      const original = input.slice();
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      displays.push(PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList());
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    }
    assert.deepEqual(displays[1], displays[0]);
    assert.deepEqual(displays[2], displays[0]);
    const actual = displays[1]!;
    // Recorded LibreOffice WASM output from @matbee/libreoffice-converter 2.7.2.
    const expected = PdfDocument.load(readFileSync(new URL("./fixtures/math-fraction-control-size/wasm.pdf", import.meta.url))).getPage(0).evaluateDisplayList();
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "12");
    for (const [index, glyph] of actual.glyphs.entries()) {
      const reference = expected.glyphs[index]!;
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontSize, reference.fontSize);
      assert.ok(Math.abs(glyph.matrix[4] - reference.matrix[4]) < 0.1);
      assert.ok(Math.abs(glyph.baselineY - reference.baselineY) < 0.1);
    }
    assert.equal(actual.paths.length, 1);
    const points = actual.paths[0]!.segments.filter(point => "x" in point);
    const reference = expected.paths[0]!.segments[0]!;
    assert.equal(reference.kind, "rect");
    if (reference.kind !== "rect") assert.fail("WASM paints its fraction rule as a filled rectangle");
    assert.ok(Math.abs(Math.min(...points.map(point => point.x)) - reference.x) < 0.1);
    assert.ok(Math.abs(Math.max(...points.map(point => point.x)) - reference.x - reference.width) < 0.1);
    assert.ok(points.every(point => Math.abs(point.y - reference.y - reference.height / 2) < 0.1));
    assert.ok(Math.abs(actual.paths[0]!.strokeWidth - reference.height) < 0.001);
  } finally { await fs.destroy(); }
});

for (const mode of ["async", "sync"] as const)
for (const type of ["bar", "lin", "noBar"])
for (const numerator of ["1", "12345"])
it(`retains fraction type and full operands with control size (${mode}, ${type}, ${numerator})`, async () => {
  const displays = [];
  for (const properties of [`<m:type m:val="${type}"/>`, `<m:type m:val="${type}"/>${control}`]) {
    const input = document(fraction(properties, numerator)), original = input.slice(), files = new Map([["/input.docx", input]]);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), numerator + (type === "lin" ? "/" : "") + "2");
    assert.ok(display.glyphs.every(glyph => glyph.fontSize === 12));
    assert.equal(display.paths.length, type === "bar" ? 1 : 0);
    assert.equal(display.glyphs[0]!.baselineY === display.glyphs.at(-1)!.baselineY, type === "lin");
    displays.push(display);
    assert.deepEqual(files.get("/input.docx"), original);
  }
  assert.deepEqual(displays[1], displays[0]);
});

for (const properties of [
  control + control,
  '<m:ctrlPr><m:unknown/></m:ctrlPr>',
  '<m:ctrlPr><w:rPr><w:sz w:val="48" unexpected="1"/></w:rPr></m:ctrlPr>',
  '<m:ctrlPr><w:rPr><w:unknown/></w:rPr></m:ctrlPr>',
  '<m:ctrlPr><w:rPr><w:sz w:val="48"><m:r><m:t>hidden</m:t></m:r></w:sz></w:rPr></m:ctrlPr>',
  '<m:ctrlPr><w:rPr/><w:rPr/></m:ctrlPr>',
  '<m:ctrlPr><w:rPr><w:sz w:val="48"/><w:sz w:val="24"/></w:rPr></m:ctrlPr>',
  ...["", "0", "-1", "NaN", "Infinity", "1e2", "48.5"].map(value => `<m:ctrlPr><w:rPr><w:sz w:val="${value}"/></w:rPr></m:ctrlPr>`),
  control + '<m:type m:val="unsupported"/>',
  control + '<m:unknown/>',
  '<m:ctrlPr><w:rPr><w:sz/></w:rPr></m:ctrlPr>',
  '<m:ctrlPr>' + '<w:rPr>'.repeat(17) + '<w:sz w:val="48"/>' + '</w:rPr>'.repeat(17) + '</m:ctrlPr>',
  '<m:ctrlPr><w:rPr>' + '<w:sz w:val="48"/>'.repeat(257) + '</w:rPr></m:ctrlPr>',
  '<m:ctrlPr><m:t>' + 'x'.repeat(4097) + '</m:t></m:ctrlPr>'
]) it(`rejects malformed or over-budget fraction controls atomically (${properties.slice(0, 90)}, ${properties.length} bytes)`, async () => {
  const input = document(fraction(properties)), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const failure of ["output limit", "cancel publication"])
it(`preserves fraction-control source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel fraction publication"));
    return backing.publish!(...args);
  }};
  const input = document(fraction(control)), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

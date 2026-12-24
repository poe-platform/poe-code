import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const script = `<m:sSup><m:e>${run("c")}</m:e><m:sup>${run("2")}</m:sup></m:sSup>`;
const root = (text: string) => `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run(text)}</m:e></m:rad>`;
const fraction = `<m:f><m:num>${run("x+1")}</m:num><m:den>${run("y-1")}</m:den></m:f>`;
function archive(body: string) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>` +
    body + '</w:body></w:document>')});
}
function document(equation = script, display = fraction) {
  return archive(
    `<w:p><w:r><w:t>Scientific notes</w:t></w:r></w:p><w:p><w:r><w:t>Energy: </w:t></w:r><m:oMath>${run("E=m")}${equation}</m:oMath><w:r><w:t> in SI units.</w:t></w:r></w:p>` +
    `<w:p><m:oMathPara><m:oMath>${display}</m:oMath></m:oMathPara></w:p><w:p><w:r><w:t>End of notes.</w:t></w:r></w:p>`);
}

for (const convert of [runSofficeCliSync, runSofficeCli]) {
  it(`preserves inline scripts and stacked fractions (${convert.name})`, async () => {
    const input = document(), original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "ScientificnotesEnergy:E=mc2inSIunits.x+1y-1Endofnotes.");
    const exponent = glyphs.find(g => g.unicode === "2")!, base = glyphs.find(g => g.unicode === "c" && g.fontName === "LiberationSerif-Italic")!;
    assert.ok(exponent.baselineY > base.baselineY + 2, "exponent must be raised");
    assert.ok(exponent.fontSize < base.fontSize, "script must be smaller");
    const numerator = glyphs.find(g => g.unicode === "x")!, denominator = glyphs.filter(g => g.unicode === "y").at(-1)!;
    assert.ok(numerator.baselineY > denominator.baselineY + 6, "fraction must be stacked");
    assert.ok(Math.abs(numerator.matrix[4] - denominator.matrix[4]) < 2, "fraction terms share a column");
    assert.equal(display.paths.length, 1, "fraction has one visible bar");
    assert.ok(display.paths[0]!.strokeColor && display.paths[0]!.strokeWidth > 0);
    for (const segment of display.paths[0]!.segments) if (segment.kind === "move" || segment.kind === "line") {
      assert.ok(segment.y > denominator.bbox[3] && segment.y < numerator.bbox[1], "bar separates numerator and denominator");
    }
    assert.ok(numerator.matrix[4] > 250, "displayed fraction is centered");
    const prose = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY);
    assert.equal(prose.map(g => g.unicode).join(""), "Scientific notes");
    // LibreOffice WASM 24.8.8: default Carlito 11pt baseline is 82.7pt from the top.
    assert.ok(prose.every(g => g.baselineY === 709.3 && g.fontName === "Carlito-Regular" && g.fontSize === 11), "preceding prose retains its geometry");
    assert.deepEqual(files.get("/input.docx"), original);
  });

  for (const operand of ["9", "12345"]) it(`renders a square root without overlapping prose (${convert.name}, ${operand})`, async () => {
    const input = archive(`<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${root(operand)}</m:oMath><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>`);
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), `Before √${operand} after`);
    const digits = display.glyphs.filter(g => operand.includes(g.unicode));
    const left = Math.min(...digits.map(g => g.bbox[0])), right = Math.max(...digits.map(g => g.bbox[2]));
    const top = Math.max(...digits.map(g => g.bbox[3]));
    assert.equal(display.paths.length, 1, "one radical overbar");
    const points = display.paths.map(path => {
      assert.ok(path.strokeColor && path.strokeWidth > 0);
      return path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
    });
    const bar = points[0]!;
    assert.ok(bar[0]!.x < left && bar[1]!.x >= right);
    assert.ok(bar.every(point => point.y > top), "overbar clears the operand");
    assert.ok(display.glyphs.find(g => g.unicode === "√")!.bbox[2] < left, "radical clears operand");
    assert.ok(display.glyphs[5]!.bbox[2] < points[0]![0]!.x, "preceding text clears radical");
    assert.ok(display.glyphs.at(-5)!.bbox[0] > bar[1]!.x, "following text clears overbar");
    assert.deepEqual(files.get("/input.docx"), input);
  });

  for (const equation of [
    '<m:r><m:rPr><m:nor m:val="invalid"/></m:rPr><m:t>x</m:t></m:r>',
    '<m:r><m:rPr><m:nor><m:t>x</m:t></m:nor></m:rPr><m:t>x</m:t></m:r>',
    '<m:r><m:rPr><m:nor/><m:unsupported/></m:rPr><m:t>x</m:t></m:r>',
    root("9").replace('m:val="1"', 'm:val="0"'),
    root("9").replace("<m:deg/>", `<m:deg>${run("3")}</m:deg>`),
    `<m:rad><m:e>${run("z")}</m:e></m:rad>`,
    '<m:sSup><m:e/>' + run('lost') + '</m:sSup>',
    '<m:f><m:fPr><m:type m:val="skw"/></m:fPr><m:num/><m:den/></m:f>',
    run('z'.repeat(4097)), run('z').repeat(130),
    '<m:e>'.repeat(17) + run('z') + '</m:e>'.repeat(17)
  ]) it(`rejects unsupported or excessive math without replacing output (${convert.name}, ${equation.length} bytes)`, async () => {
    const input = document(equation), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
    assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(files.get("/input.docx"), input);
  });

  it(`lays out nested fractions and paired scripts without overlap (${convert.name})`, async () => {
    const paired = `<m:sSubSup><m:e>${run("A")}</m:e><m:sub>${run("j")}</m:sub><m:sup>${run("k")}</m:sup></m:sSubSup>`;
    const nested = `<m:f><m:num>${paired}</m:num><m:den>${fraction}</m:den></m:f>`;
    const input = document(`<m:sSub><m:e>${run("H")}</m:e><m:sub>${run("2")}</m:sub></m:sSub>`, nested);
    const files = new Map([["/input.docx", input]]);
    assert.equal((await convert(["--convert-to", "pdf", "/input.docx"], files)).exitCode, 0);
    const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    const glyph = (value: string) => display.glyphs.find(g => g.unicode === value)!;
    assert.ok(glyph("2").baselineY < glyph("H").baselineY - 2);
    assert.ok(glyph("k").bbox[1] > glyph("j").bbox[3]);
    assert.ok(glyph("A").baselineY > glyph("x").baselineY);
    assert.equal(display.paths.length, 2);
  });

  it(`reserves line and page space for equations (${convert.name})`, async () => {
    const input = archive('<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(34) +
      `<w:p><w:r><w:t>${'word '.repeat(16)}</w:t></w:r><m:oMath>${fraction}</m:oMath><w:r><w:t> tail</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr>`);
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 2);
    const display = pdf.getPage(1).evaluateDisplayList();
    assert.equal(display.paths.length, 1);
    assert.ok(display.glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558 && g.bbox[1] >= 54 && g.bbox[3] <= 740));
    assert.ok(pdf.extractText().includes('tail'));
  });
}

for (const mode of ["sync", "async", "command"] as const)
for (const archival of [false, true])
for (const repeated of [false, true])
it(`retains searchable square roots in reading order (${mode}, PDF/A=${archival}, repeated=${repeated})`, async () => {
  const equation = root("9") + (repeated ? run("+") + root("9") : "");
  const input = archive(`<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>`);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const format = archival ? 'pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"1"}}' : "pdf";
  const args = ["--headless", "--convert-to", format, "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), repeated ? "Before√9+√9after" : "Before√9after");
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), repeated ? "Before √9+√9 after" : "Before √9 after", "radicals and operands are painted");
    assert.equal(display.paths.length, repeated ? 2 : 1, "each radical has one overbar");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const factory of [createSofficeCommand, createLibreofficeCommand]) {
  for (const failure of [undefined, "output limit", "cancel publication"] as const) it(`${factory.name} preserves equation publication and resource behavior (${failure ?? "success"})`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(root("9")), previous = Uint8Array.of(1, 2, 3);
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort(new Error("cancel equation publication"));
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const command = factory(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
      const convert = async () => command.execute({command: command.name, cwd: "/", env: {}, fs, signal: controller.signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure) {
        await assert.rejects(convert);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      } else {
        assert.equal((await convert()).exitCode, 0);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
        assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 2);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await backing.destroy(); }
  });
}

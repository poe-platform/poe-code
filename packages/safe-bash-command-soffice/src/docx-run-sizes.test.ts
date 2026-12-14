import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const run = (text: string, size?: number, properties = "") => `<w:r><w:rPr>${size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string, width = 12240) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="${width}"/></w:sectPr></w:body></w:document>`)
});

for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) {
  it(`preserves mixed DOCX run sizes, weights and advances (${route})`, async () => {
    const cases = [
      [["Before ", 11], ["Target", 24], [" After", 11]],
      [["Default ", 11], ["Small ", 8], ["Large ", 30], ["Reset", 11]],
      [["é", 11], ["tiny", 6.5], ["BIG", 24], ["end", 11]]
    ] as const;
    const input = document(cases.map(parts => `<w:p>${parts.map(([text, size]) => run(text, size === 11 ? undefined : size)).join("")}</w:p>`).join("")
      + `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("Heading")}</w:p>`);
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
      await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, stderr);
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    // Use independent Helvetica metrics to check every advance, including spaces.
    const independent = await PDFDocument.load(output), font = await independent.embedFont(StandardFonts.Helvetica);
    let offset = 0;
    for (const parts of cases) {
      let x = 54.1;
      const baseline = glyphs[offset]!.baselineY;
      for (const [text, size] of parts) for (const char of text) {
        const glyph = glyphs[offset++]!;
        assert.equal(glyph.unicode, char);
        assert.equal(glyph.fontName, "Helvetica");
        assert.equal(glyph.fontSize, size);
        assert.equal(glyph.baselineY, baseline);
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `${char}: ${glyph.matrix[4]} != ${x}`);
        x += font.widthOfTextAtSize(char, size);
      }
    }
    assert.ok(glyphs.slice(offset).every(g => g.fontName === "Helvetica-Bold" && g.fontSize === 18));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
  });
}

for (const convert of [runSofficeCliSync, runSofficeCli]) it(`wraps mixed run sizes using actual glyph widths and line heights (${convert.name})`, async () => {
  // 100 pt content width: default "A " + 24 pt "WW" fit, another " WW" does not.
  const input = document(`<w:p>${run("A ")}${run("WW WW WW", 24)}${run(" end")}</w:p><w:p>${run("Next")}</w:p>`, 4160);
  const files = new Map([["/input.docx", input]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  assert.deepEqual([...lines.values()].map(line => line.map(g => g.unicode).join("")), ["A WW", "WW WW", "end", "Next"]);
  for (const line of lines.values()) assert.ok(line.every(g => g.bbox[2] <= 154.002), "text must fit content width");
  const baselines = [...lines.keys()];
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - 27.6) < 0.002);
  // The 24pt line advances 27.6pt, then the 11pt run restores the 12.25pt font-ascent difference.
  assert.ok(Math.abs(baselines[1]! - baselines[2]! - 15.35) < 0.002);
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves sized DOCX source and existing output on ${failure}`, async () => {
  const input = document(`<w:p>${run("Default ")}${run("Large", 24)}</w:p>`), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

it("keeps sized bold/italic runs and long-word pagination identical across renderers", async () => {
  const body = `<w:p>${run("  Default ")}${run("W".repeat(100), 24, "<w:b/>")}${run(" tiny ", 8, "<w:i/>")}${run("end")}</w:p>`;
  const input = document(body, 4160);
  let reference: unknown;
  for (const convert of [runSofficeCliSync, runSofficeCli]) {
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.ok(pdf.pageCount > 1, "large runs must paginate");
    const pages = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs);
    const glyphs = pages.flat().filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), "Default" + "W".repeat(100) + "tinyend");
    assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 154.002));
    assert.ok(glyphs.slice(7, 107).every(g => g.fontSize === 24 && g.fontName === "Helvetica-Bold"));
    assert.ok(glyphs.slice(107, 111).every(g => g.fontSize === 8 && g.fontName === "Helvetica-Oblique"));
    const geometry = pages.map(page => page.filter(g => g.unicode.trim()).map(g => [g.unicode, g.fontName, g.fontSize, Number(g.matrix[4].toFixed(3)), Number(g.baselineY.toFixed(3))]));
    if (reference) assert.deepEqual(geometry, reference);
    reference = geometry;
  }
});

import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (alignment?: string, target = run("Target paragraph") + "<w:r><w:br/></w:r>" + run("Continuation line"), before = false, width = 12240) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:pf="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Anchor before")}</w:p><w:p><pf:pPr>${alignment === undefined ? "" : `<w:jc w:val="${alignment}"/>`}${before ? "<w:pageBreakBefore/>" : ""}</pf:pPr>${target}</w:p><w:p>${run("Anchor after")}</w:p><w:sectPr><w:pgSz w:w="${width}"/></w:sectPr></w:body></w:document>`)
});
const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
      await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  } finally { await fs.destroy(); }
}

for (const route of routes) for (const alignment of [undefined, "left", "center", "right"]) for (const before of [false, true]) {
  it(`positions each DOCX line and preserves neighboring paragraphs (${route}, ${alignment ?? "absent"}, break=${before})`, async () => {
    const output = await convert(document(alignment, undefined, before), route), pdf = PdfDocument.load(output);
    const independent = await PDFDocument.load(output), font = await independent.embedFont(StandardFonts.Helvetica);
    assert.equal(pdf.pageCount, before ? 2 : 1);
    const glyphs = Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat();
    const texts = ["Anchor before", "Target paragraph", "Continuation line", "Anchor after"];
    assert.equal(glyphs.map(g => g.unicode).join(""), texts.join(""));
    let offset = 0;
    for (const [index, text] of texts.entries()) {
      const line = glyphs.slice(offset, offset + text.length); offset += text.length;
      // Independent Helvetica advances, without kerning (the PDF emits individual glyph advances).
      const width = [...text].reduce((sum, char) => sum + font.widthOfTextAtSize(char, 11), 0);
      const shift = index === 1 || index === 2 ? alignment === "center" ? (504 - width) / 2 : alignment === "right" ? 504 - width : 0 : 0;
      assert.ok(Math.abs(line[0]!.matrix[4] - 54 - shift) < 0.002, `${text}: x=${line[0]!.matrix[4]}, expected ${54 + shift}`);
      const baseline = [720, before ? 720 : 700, before ? 705 : 685, before ? 685 : 665][index];
      assert.ok(line.every(g => g.baselineY === baseline), "alignment preserves vertical positions");
    }
    if (before) assert.equal(pdf.getPage(0).extractText(), "Anchor before");
  });
}

for (const route of ["sync", "soffice"] as const) for (const alignment of ["center", "right"]) {
  it(`aligns wrapped mixed-size and styled runs (${route}, ${alignment})`, async () => {
    const target = run("wide ", "<w:b/>") + run("WW WW WW", '<w:sz w:val="48"/><w:i/>') + run(" end");
    const output = await convert(document(alignment, target, false, 4160), route), pdf = PdfDocument.load(output);
    const independent = await PDFDocument.load(output);
    const fonts = new Map(await Promise.all([StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique].map(async name => [name as string, await independent.embedFont(name)] as const)));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    const targetLines = [...lines.values()].slice(1, -1);
    assert.ok(targetLines.length > 1);
    assert.equal(targetLines.flat().map(g => g.unicode).join("").split(" ").join(""), "wideWWWWWWend");
    for (const line of targetLines) {
      const width = line.reduce((sum, g) => sum + fonts.get(g.fontName)!.widthOfTextAtSize(g.unicode, g.fontSize), 0);
      const expected = 54 + (100 - width) / (alignment === "center" ? 2 : 1);
      assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.002, `${line[0]!.matrix[4]} != ${expected}`);
    }
  });
}

for (const failure of ["output limit", "cancel publication"] as const) it(`preserves aligned DOCX source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document("center"), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {})[0]!;
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

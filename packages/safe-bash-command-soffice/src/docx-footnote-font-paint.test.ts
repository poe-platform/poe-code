import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-footnote-font-paint/wasm.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}
function close(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 0.0001, `${label}: ${actual}, expected ${expected}`);
}

// Recorded Matbee LibreOffice WASM 2.7.2: four changed widths and five unchanged
// controls. Relative positions exclude the separate first-note-glyph offset.
// Original document, styles, theme, settings and note XML are retained.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.slice(0, 1))
it(`paints footnote ${sample.name} with embedded advances (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-font-paint/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const note = glyphs.filter(g => g.fontSize === 11 && g.unicode === sample.text[0]);
  assert.equal(note.map(g => g.unicode).join(""), sample.text);
  assert.equal(glyphs.filter(g => !note.includes(g)).map(g => g.unicode).join(""), "Before 1after.Second body paragraph.1");
  // The generated Arial 11pt number advances 6.1pt from the 90.1pt origin.
  close(note[0]!.matrix[4], 96.2, "LTR note paint origin");
  for (const [index, glyph] of note.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    close(page.height - glyph.baselineY, sample.origin[1]!, "original baseline");
    close(glyph.matrix[4] - note[0]!.matrix[4], sample.x[index]!, "relative glyph position");
    assert.ok(glyph.outline?.segments.length);
  }
});

const base = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-footnote-font-paint/arial-t.docx", import.meta.url))));
function mixedNote(kerning = false) {
  const runs = [
    ["tt", "Arial", 11, '<w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/>'],
    ["AA", "Times New Roman", 16, "<w:b/><w:i/>"],
    ["ff", "Courier New", 9, ""],
    ["tt", "Arial", 12, '<w:vertAlign w:val="superscript"/>'],
    ["AA", "Arial", 11, '<w:spacing w:val="20"/><w:w w:val="80"/>'],
    ["AV", "Arial", 11, kerning ? '<w:kern w:val="2"/>' : ""]
  ] as const;
  const xml = `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${runs.map(([text, font, size, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:footnote></w:footnotes>`;
  return createStoredZipArchive({...base, "word/footnotes.xml": new TextEncoder().encode(xml)});
}
for (const route of ["command", "sync"] as const) for (const kerning of [false, true])
it(`preserves mixed footnote run layout and decorations (${route}, kerning=${kerning})`, async () => {
  const page = (await convert(mixedNote(kerning), route)).getPage(0), display = page.evaluateDisplayList();
  const note = display.glyphs.filter(g => g.baselineY < 100);
  assert.equal(note.map(g => g.unicode).join(""), "1ttAAffttAAAV");
  // WASM 2.7.2 positions include completed Writer portion rounding.
  // Mixed scaling/kerning controls allow one 720-DPI device pixel.
  const origins = [90.1, 96.75, 99.797, 102.85, 113.506, 124.2, 129.6, 135, 136.932, 138.85, 145.7052, 152.6, kerning ? 159.112 : 159.926];
  const fonts = ["LiberationSans", "LiberationSans", "LiberationSans", "LiberationSerif-BoldItalic", "LiberationSerif-BoldItalic", "LiberationMono", "LiberationMono", ...Array<string>(6).fill("LiberationSans")];
  const sizes = [12, 11, 11, 16, 16, 9, 9, 7, 7, 8.8, 8.8, 11, 11];
  for (const [index, glyph] of note.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.1, `mixed run paint origin: ${glyph.matrix[4]}, expected ${origins[index]}`);
    close(glyph.baselineY, index === 7 || index === 8 ? 80.2 : 75.45, "mixed run baseline");
    assert.equal(glyph.fontName, fonts[index]);
    assert.equal(glyph.fontSize, sizes[index]);
  }
  const highlights = display.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1);
  assert.equal(highlights.length, kerning ? 2 : 1);
  const start = kerning ? 96.673828 : 96.672, end = kerning ? 102.786133 : 102.788;
  let width = 0;
  for (const path of highlights) for (const segment of path.segments) {
    assert.equal(segment.kind, "rect");
    if (segment.kind === "rect") width += segment.width;
  }
  close(width, end - start, "unchanged highlight length");
  const decorations = display.paths.filter(path => path.segments[0]?.kind === "move");
  assert.equal(decorations.length, kerning ? 4 : 2);
  for (const path of decorations) {
    const first = path.segments[0]!, last = path.segments[1]!;
    assert.ok(first.kind === "move" && last.kind === "line");
    close(last.x - first.x, (end - start) / (kerning ? 2 : 1), "unchanged decoration length");
  }
});

for (const route of ["command", "sync"] as const)
it(`preserves CJK footnote decoration lengths (${route})`, async () => {
  const xml = new TextDecoder().decode(base["word/footnotes.xml"])
    .replace("tttttttt", "ああ").replace('<w:sz w:val="22"/>', '<w:sz w:val="22"/><w:u w:val="single"/><w:strike/>');
  const page = (await convert(createStoredZipArchive({...base, "word/footnotes.xml": new TextEncoder().encode(xml)}), route)).getPage(0);
  const display = page.evaluateDisplayList(), note = display.glyphs.filter(g => g.unicode === "あ");
  assert.equal(note.length, 2);
  close(note[1]!.matrix[4] - note[0]!.matrix[4], 11, "CJK advance");
  const decorations = display.paths.filter(path => path.segments[0]?.kind === "move");
  assert.equal(decorations.length, 2);
  for (const path of decorations) {
    const first = path.segments[0]!, last = path.segments[1]!;
    assert.ok(first.kind === "move" && last.kind === "line");
    close(last.x - first.x, 22, "CJK decoration length");
  }
});

for (const failure of ["output limit", "cancellation"] as const)
it(`keeps footnote glyph output atomic on ${failure}`, async () => {
  const input = mixedNote(), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel footnote painting");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

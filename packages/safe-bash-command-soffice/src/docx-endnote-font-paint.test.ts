import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-endnote-font-paint/wasm.json" with {type: "json"};
import mixedReference from "./fixtures/docx-endnote-font-paint/mixed-wasm.json" with {type: "json"};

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
it(`paints endnote ${sample.name} with embedded advances (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-font-paint/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const note = glyphs.filter(g => g.fontSize === 11 && g.unicode === sample.text[0]);
  assert.equal(note.map(g => g.unicode).join(""), sample.text);
  assert.equal(glyphs.filter(g => !note.includes(g)).map(g => g.unicode).join(""), "Before iafter.Second body paragraph.i");
  // The 11pt Arial label now advances by 2.45pt instead of 2.442pt.
  close(note[0]!.matrix[4], sample.origin[0]! + 0.1 + 0.008, "LTR note paint origin");
  for (const [index, glyph] of note.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    close(page.height - glyph.baselineY, sample.origin[1]!, "original baseline");
    close(glyph.matrix[4] - note[0]!.matrix[4], sample.x[index]!, "relative glyph position");
    assert.ok(glyph.outline?.segments.length);
  }
});

const base = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-endnote-font-paint/arial-t.docx", import.meta.url))));
// WASM renders equivalent joined/split formatting portions identically.
for (const route of ["command", "file", "async", "sync"] as const)
for (const font of ["Arial", "Times New Roman", "Courier New"])
it(`joins equivalent endnote runs (${font}, ${route})`, async () => {
  const make = (split: boolean) => {
    const properties = `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="22"/></w:rPr>`;
    const runs = (split ? ["tttt", "tttt"] : ["tttttttt"]).map(text => `<w:r>${properties}<w:t>${text}</w:t></w:r>`).join("");
    const xml = `<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r>${runs}</w:p></w:endnote></w:endnotes>`;
    return createStoredZipArchive({...base, "word/endnotes.xml": new TextEncoder().encode(xml)});
  };
  const joined = (await convert(make(false), route)).getPage(0).evaluateDisplayList();
  const split = (await convert(make(true), route)).getPage(0).evaluateDisplayList();
  assert.equal(split.glyphs.length, joined.glyphs.length);
  for (const [index, glyph] of split.glyphs.entries()) {
    const expected = joined.glyphs[index]!;
    assert.equal(glyph.unicode, expected.unicode);
    assert.equal(glyph.fontName, expected.fontName);
    assert.equal(glyph.fontSize, expected.fontSize);
    close(glyph.matrix[4], expected.matrix[4], "equivalent run glyph x");
    close(glyph.baselineY, expected.baselineY, "equivalent run baseline");
  }
  assert.deepEqual(split.paths, joined.paths);
});

function mixedNote(kerning = false) {
  const runs = [
    ["tt", "Arial", 11, '<w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/>'],
    ["AA", "Times New Roman", 16, "<w:b/><w:i/>"],
    ["ff", "Courier New", 9, ""],
    ["tt", "Arial", 12, '<w:vertAlign w:val="superscript"/>'],
    ["AA", "Arial", 11, '<w:spacing w:val="20"/><w:w w:val="80"/>'],
    ["AV", "Arial", 11, kerning ? '<w:kern w:val="2"/>' : ""]
  ] as const;
  const xml = `<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r>${runs.map(([text, font, size, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:endnote></w:endnotes>`;
  // Keep the reduced fixture's document parts intact, adding only the package
  // metadata required to open this exact generated input in LibreOffice WASM.
  const packageParts = Object.fromEntries(Object.entries(mixedReference.packageParts).map(([name, value]) => [name, new TextEncoder().encode(value)]));
  return createStoredZipArchive({...base, ...packageParts, "word/endnotes.xml": new TextEncoder().encode(xml)});
}
for (const route of ["command", "sync"] as const) for (const kerning of [false, true])
it(`preserves mixed endnote run layout and decorations (${route}, kerning=${kerning})`, async () => {
  const input = mixedNote(kerning), expected = mixedReference.samples.find(sample => sample.kerning === kerning)!;
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256, "exact WASM reference input");
  const page = (await convert(input, route)).getPage(0), display = page.evaluateDisplayList();
  const note = display.glyphs.slice(-13);
  assert.equal(note.map(g => g.unicode).join(""), "ittAAffttAAAV");
  assert.equal(display.glyphs.slice(0, -13).map(g => g.unicode).join(""), "Before iafter.Second body paragraph.");
  // Completed Arial tt and Times AA portions advance by 6.1pt and 21.35pt.
  // Internal glyph paint, shaping, tracking, scripts and decoration widths stay unchanged.
  const shaped = route === "sync" && kerning;
  const origins = shaped
    ? [90, 92.666016, 95.713016, 98.77832, 109.43432, 120.12207, 125.52207, 130.923828, 132.862828, 134.813477, 141.683008, 148.552539]
    : [90, 92.664, 95.711, 98.764, 109.42, 120.114, 125.514, 130.914, 132.844933, 134.775865, 141.635465, 148.495065, 155.821065];
  const fonts = ["LiberationSans", "LiberationSans", "LiberationSans", "LiberationSerif-BoldItalic", "LiberationSerif-BoldItalic", "LiberationMono", "LiberationMono", ...Array<string>(6).fill("LiberationSans")];
  const sizes = [12, 11, 11, 16, 16, 9, 9, 7, 7, 8.8, 8.8, 11, 11];
  for (const [index, glyph] of note.entries()) {
    // The 12pt label advances by 2.65pt instead of 2.664pt; the shaped route is separate.
    if (kerning && index === 12) {
      // Compare the pair independently of preceding tracking/script layout.
      // Absolute residuals and the superseded measurements are retained with the reference.
      close(glyph.matrix[4] - note[11]!.matrix[4], expected.note[12]!.x - expected.note[11]!.x, "WASM kerned AV paint advance");
    } else close(glyph.matrix[4], origins[index]! + 0.1 - (!shaped && index > 0 ? 0.014 : 0), "mixed run paint origin");
    close(glyph.baselineY, index === 7 || index === 8 ? 656.35 : 651.6, "mixed run baseline");
    assert.equal(glyph.fontName, fonts[index]);
    assert.equal(glyph.fontSize, sizes[index]);
  }
  const highlights = display.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1);
  assert.equal(highlights.length, shaped ? 2 : 1);
  const start = shaped ? 92.666016 : 92.664, end = shaped ? 98.77832 : 98.78;
  let width = 0;
  for (const path of highlights) for (const segment of path.segments) {
    assert.equal(segment.kind, "rect");
    if (segment.kind === "rect") width += segment.width;
  }
  // Highlight spans use the original hmtx advance: two 569-unit Arial t glyphs.
  close(width, shaped ? end - start : 2 * 569 * 11 / 2048, "unchanged highlight length");
  const decorations = display.paths.filter(path => path.segments[0]?.kind === "move");
  assert.equal(decorations.length, shaped ? 4 : 2);
  for (const path of decorations) {
    const first = path.segments[0]!, last = path.segments[1]!;
    assert.ok(first.kind === "move" && last.kind === "line");
    close(last.x - first.x, (end - start) / (shaped ? 2 : 1), "unchanged decoration length");
  }
});

for (const route of ["command", "sync"] as const)
it(`preserves CJK endnote decoration lengths (${route})`, async () => {
  const xml = new TextDecoder().decode(base["word/endnotes.xml"])
    .replace("tttttttt", "ああ").replace('<w:sz w:val="22"/>', '<w:sz w:val="22"/><w:u w:val="single"/><w:strike/>');
  const page = (await convert(createStoredZipArchive({...base, "word/endnotes.xml": new TextEncoder().encode(xml)}), route)).getPage(0);
  const display = page.evaluateDisplayList(), note = display.glyphs.filter(g => g.unicode === "あ");
  assert.equal(note.length, 2);
  close(note[1]!.matrix[4] - note[0]!.matrix[4], 11, "CJK advance");
  const decorations = display.paths.filter(path => path.segments[0]?.kind === "move");
  assert.equal(decorations.length, route === "sync" ? 4 : 2);
  for (const path of decorations) {
    const first = path.segments[0]!, last = path.segments[1]!;
    assert.ok(first.kind === "move" && last.kind === "line");
    close(last.x - first.x, route === "sync" ? 11 : 22, "CJK decoration length");
  }
});

for (const failure of ["output limit", "cancellation"] as const)
it(`keeps endnote glyph output atomic on ${failure}`, async () => {
  const input = mixedNote(), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel endnote painting");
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

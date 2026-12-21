import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {DocxStoryLines} from "./docx-stories.js";
import {docxFootnoteParagraph} from "./docx-footnotes.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";

import recorded from "./fixtures/docx-footnote-primary-ctl/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Baselines recorded from @matbee/libreoffice-converter 2.7.2 WASM.
// Font identity and sizes remain independent controls; note baselines use WASM for both scripts.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of recorded.filter(sample => route === "command" || sample.name.endsWith("hebrew-11")))
it(`retains primary CTL footnote metrics: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-footnote-primary-ctl/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const before = sample.glyphs[index]!;
    assert.equal(glyph.unicode, before.char);
    assert.equal(glyph.fontName.split("+").at(-1), before.font);
    if (index >= glyphs.length - 2) assert.ok(Math.abs(glyph.fontSize - before.size) < 0.01, `size ${index}: ${glyph.fontSize} vs ${before.size}`);

    assert.ok(Math.abs(glyph.matrix[4] - before.xy[0]!) < (index >= glyphs.length - 2 ? 0.1 : 0.01));
    // Both Latin and Hebrew note baselines match WASM; body baselines stay unchanged.
    const baseline = index >= glyphs.length - 2 ? sample.baseline : before.xy[1]!;
    assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.001,
      `${index}: expected ${baseline}, got ${792 - glyph.baselineY}`);
  }
});

// Primary font ascent and descent are independent maxima across note portions.
for (const [family, ascent] of [["Noto Sans", 11.75], ["DejaVu Sans", 10.2]] as const)
for (const reverse of [false, true])
it(`uses explicit ${family} metrics across mixed runs (reversed=${reverse})`, () => {
  const lines = new DocxStoryLines(200, 700);
  const runs = [
    {text: "א", style: {size: 11, sizeCs: 11, fontFamilyCs: family}},
    {text: "M", style: {size: 12, fontFamily: "Courier" as const}}
  ];
  if (reverse) runs.reverse();
  for (const run of runs) lines.addParagraphText(run.text, run.style);
  lines.endParagraph(new AbortController().signal);
  const line = lines.lines[0]!;
  assert.ok(Math.abs(line.fontAscent! - ascent) < 0.001);
  assert.ok(Math.abs(line.fontDescent! - 3.6) < 0.001, "the Latin run supplies the deeper descent");
  const natural = ascent + 3.6;
  for (const [spacing, height, descent] of [
    [undefined, natural, 3.6],
    [{rule: "auto", line: 360}, natural + Math.trunc(line.fontHeight! * 10) / 20, 3.6 + Math.trunc(line.fontHeight! * 10) / 20],
    [{rule: "exact", line: 400}, 20, 4],
    [{rule: "atLeast", line: 400}, 20, 3.6]
  ] as const) {
    const note = docxFootnoteParagraph(lines.lines, spacing, 0, 0, 0, {})[0]!;
    assert.ok(typeof note !== "string");
    assert.ok(Math.abs(note.height - height) < 0.001);
    assert.ok(Math.abs(note.descent! - descent) < 0.001);
  }
});

it("retains primary CTL face styling independently of the drawn glyph", () => {
  for (const [boldCs, italicCs, face] of [[false, false, "Regular"], [true, false, "Bold"], [false, true, "Italic"], [true, true, "BoldItalic"]] as const) {
    const style = {start: 0, length: 2, size: 11, bold: false, italic: false, fontFamilyCs: "Noto Sans", boldCs, italicCs};
    const glyph = docxBidiText("א", [style], false, new AbortController().signal)!.line(0, 2).glyphs[0]!;
    assert.equal(glyph.primaryFont, docxEmbeddedFont(face, "Noto Sans"));
    assert.equal(glyph.font, docxEmbeddedFont(boldCs ? italicCs ? "UnicodeBoldItalic" : "UnicodeBold" : italicCs ? "UnicodeItalic" : "Unicode"));
    assert.equal(glyph.size, 11);
  }
});

it("keeps primary CTL metrics separate from Latin and unresolved runs", () => {
  for (const fontFamilyCs of [undefined, "Noto Sans"]) {
    const glyphs = docxBidiText("Mא", [{start: 0, length: 3, size: 11, bold: false, italic: false, fontFamilyCs}], false, new AbortController().signal)!.line(0, 3).glyphs;
    assert.equal(glyphs.find(glyph => glyph.unicode === "M")!.primaryFont, undefined);
    assert.equal(glyphs.find(glyph => glyph.unicode === "א")!.primaryFont,
      fontFamilyCs ? docxEmbeddedFont("Regular", "Noto Sans") : undefined);
  }
});

for (const failure of ["output limit", "cancel publication"] as const)
for (const route of ["command", "file"] as const)
it(`preserves primary CTL source and existing output on ${failure} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-footnote-primary-ctl/note-hebrew-linebox-footnote-ltr-hebrew-11.docx", import.meta.url)));
  const original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error("cancel publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file"
      ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io}),
    failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

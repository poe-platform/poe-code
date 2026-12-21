import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import endnotes from "./fixtures/docx-endnote-justified-space/reference.json" with {type: "json"};
import {DocxStoryLines} from "./docx-stories.js";
import fractional from "./fixtures/docx-footnote-fractional-space/reference.json" with {type: "json"};
import footnotes from "./fixtures/docx-footnote-justified-space/reference.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: "output limit" | "cancellation" | "cancel publication") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    if (failure === "cancellation") controller.abort();
    const publish = fs.publish!;
    let published = false;
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384, "bounded publication chunks");
        published = true;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const execute = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure) await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    }
    if (failure === "cancel publication" || !failure && mode === "command") assert.ok(published);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 output. Check the blue text's
// cumulative glyph origins, including stretched spaces, independently of the
// separate black note label. Correct-budget widths exclude the 192.1pt boundary.
// Width 270 and paired left alignments are controls.
for (const [story, reference] of [["endnote", endnotes], ["footnote", footnotes]] as const)
for (const mode of ["command", "sync"] as const)
for (const [name, expected] of Object.entries(reference))
it(`${mode} keeps justified ${story} gaps cumulative: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-${story}-justified-space/${name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const blue = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => Math.abs(g.color.b - 0xa3 / 255) < 0.001);
  assert.equal(blue.slice(-4).map(g => g.unicode).join(""), "Tail");
  assert.ok(blue.at(-1)!.baselineY < blue[0]!.baselineY, "hard break preserves the tail line");
  const glyphs = blue.slice(0, -4);
  assert.equal(glyphs.length, expected.glyphs.length);
  const visibleError = Math.max(...glyphs.map((glyph, index) => glyph.unicode.trim()
    ? Math.abs(glyph.matrix[4] - Number(expected.glyphs[index]![1])) : 0));
  assert.ok(visibleError < 0.001, `visible glyph X error: ${visibleError}pt`);
  glyphs.forEach((glyph, index) => {
    const [text, x, top, font, size] = expected.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
    for (const [channel, value] of [[glyph.color.r, 0x34], [glyph.color.g, 0x66], [glyph.color.b, 0xa3]])
      assert.ok(Math.abs(channel! - value! / 255) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.001, `glyph ${index} X: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(top)) < 0.001, `glyph ${index} baseline`);
  });
});

for (const story of ["endnote", "footnote"] as const)
for (const failure of ["output limit", "cancellation", "cancel publication"] as const)
it(`keeps justified ${story} output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-${story}-justified-space/${story}-both-w360.docx`, import.meta.url)));
  await convert(input, "command", failure);
});

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// The split control divides identical formatting into extra XML runs; it shares
// the unsplit reference. Check all painted spaces, real 12/18/12pt boundaries,
// the Intro paragraph and the hard-broken Tail, including uniform/left controls.
for (const mode of ["command", "sync"] as const)
for (const [name, expected] of Object.entries(fractional))
it(`${mode} retains fractional footnote portion expansion: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-fractional-space/${name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => Math.abs(g.color.b - 0xa3 / 255) < 0.001);
  assert.equal(glyphs.length, expected.glyphs.length);
  glyphs.forEach((glyph, index) => {
    const [text, x, top, font, size] = expected.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
    for (const [channel, value] of [[glyph.color.r, 0x34], [glyph.color.g, 0x66], [glyph.color.b, 0xa3]])
      assert.ok(Math.abs(channel! - value! / 255) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.001, `glyph ${index} X: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(top)) < 0.001, `glyph ${index} baseline`);
  });
});

// Writer uses hundredths of a twip before CalcSpacing truncates each portion.
// Three spaces with one/two twips of glue advance by 0/1 twips, not 1/2;
// two of three spaces with two twips of glue advance by 1 twip, not zero.
for (const [prefix, suffix, width, expected] of [
  ["a a a ", "B", 54, 43.2],
  ["a a a ", "B", 54.05, 43.25],
  ["a a ", "b b", 61.25, 28.85]
] as const)
it(`truncates completed footnote spacing at Writer precision (${width}pt)`, () => {
  const lines = new DocxStoryLines(width, 100);
  lines.roundFootnotePortions = true;
  lines.alignment = "both";
  lines.add(prefix, {fontFamily: "Courier", size: 12});
  lines.add(suffix, {fontFamily: "Courier", size: 18});
  lines.endLine(undefined, true);
  assert.equal(lines.lines.length, 1);
  const next = lines.lines[0]!.runs.find(run => "text" in run && run.size === 18)!;
  assert.ok(Math.abs(next.x - expected) < 0.0001, `${next.x} vs ${expected}`);
});

for (const failure of ["output limit", "cancellation", "cancel publication"] as const)
it(`keeps mixed-size footnote output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-footnote-fractional-space/footnote-words-size-both-w270.docx", import.meta.url)));
  await convert(input, "command", failure);
});

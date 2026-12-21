import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-nbsp-tracking/table-metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function fixture(text = "HH\u00a0HH", tracking = -40, underline = "none", width = 6000, alignment = "left") {
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url)));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replace("HH&#160;HH", text).replace('<w:spacing w:val="-40"/>', `<w:spacing w:val="${tracking}"/>`)
    .replace('<w:u w:val="none"/>', `<w:u w:val="${underline}"/>`)
    .replaceAll('w:w="6000"', `w:w="${width}"`).replace('w:val="left"', `w:val="${alignment}"`);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Compare authored nonspace glyphs; decorated reference PDFs also paint synthetic spaces.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of measurements)
if (route === "command" || route === "sync" || sample.id === "nbsp--40-single")
it(`preserves table hard-blank advances ${sample.id} (${route})`, async () => {
  const [space, ...parts] = sample.id.split("-"), underline = parts.pop()!, tracking = Number(parts.join("-"));
  const text = space === "ordinary" ? "HH HH" : "HH\u00a0HH";
  const display = await convert(await fixture(text, tracking, underline), route);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), `Before ${text} AfterSecond body paragraph.`);
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.15, `${glyph.unicode} x=${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.y[index]!) < 0.002);
    assert.equal(glyph.fontSize, glyph.unicode === "H" ? 8 : 12);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  if (sample.id === "nbsp--40-single") {
    const ends = display.paths.flatMap(path => path.segments.flatMap(segment => segment.kind === "line" ? [segment.x] : []));
    assert.ok(Math.abs(Math.max(...ends) - 151.35) < 0.15, `underline endpoint ${Math.max(...ends)}`);
  }
});

// Both zero and negative tracking complete hard-blank portions: at 8pt Arial, H/HH/blank
// occupy 5.8/11.55/2.2pt versus PDF advances 5.776/11.552/2.216. Include the
// following ordinary space: a final untracked H also completes to 5.8pt
// before changing back to the 12pt run, rather than retaining 5.776pt.
// Device quantization makes the first tracked H interval 4.472pt (recorded
// ordinary-cell control), versus its 5.776pt untracked PDF advance.
// A completed HH contracts by the clamped 1.3pt; blanks add no contraction.
// The following formatting run retains its existing raw negative endpoint.
for (const [text, shifts] of [
  ["\u00a0HH", [0, 0, -1.304, -1.294]],
  ["HH\u00a0", [0, -1.304, -1.3, -1.3]],
  ["H\u00a0\u00a0H", [0, 0, 0, 0, -0.024]],
  ["\u00a0H\u00a0H\u00a0", [0, 0, 0, 0, 0, 0]]
] as const) for (const route of ["command", "sync"] as const)
it(`preserves repeated and edge cell hard blanks ${JSON.stringify(text)} (${route})`, async () => {
  const plain = await convert(await fixture(text, 0), route), tracked = await convert(await fixture(text), route);
  assert.equal(tracked.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  for (const [index, shift] of shifts.entries()) {
    assert.ok(Math.abs(tracked.glyphs[7 + index]!.matrix[4] - plain.glyphs[7 + index]!.matrix[4] - shift) < 0.002, `index ${index}: shift ${tracked.glyphs[7 + index]!.matrix[4] - plain.glyphs[7 + index]!.matrix[4]}, expected ${shift}`);
    assert.equal(tracked.glyphs[7 + index]!.baselineY, plain.glyphs[7 + index]!.baselineY);
  }
});

for (const route of ["command", "sync"] as const)
it(`wraps the whole cell hard-blank word using its corrected width (${route})`, async () => {
  const display = await convert(await fixture("HH\u00a0HH", -40, "none", 1430), route);
  const lines = new Map<number, string>();
  for (const glyph of display.glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], ["Before", "HH\u00a0HH After", "Second body paragraph."]);
});

for (const route of ["command", "sync"] as const)
it(`measures hard-blank cell portions for right alignment (${route})`, async () => {
  const plain = await convert(await fixture("HH\u00a0HH", 0, "none", 6000, "right"), route);
  const tracked = await convert(await fixture("HH\u00a0HH", -40, "none", 6000, "right"), route);
  // The zero-tracking baseline now completes text and hard-blank alignment
  // portions independently. Alignment measurement is unchanged; the plain
  // line begins one twip later than whole-run alignment measurement.
  const first = tracked.glyphs[0]!.matrix[4] - plain.glyphs[0]!.matrix[4];
  assert.ok(Math.abs(first - 2.546) < 0.002, `line shift ${first}`);
  const after = tracked.glyphs.find(g => g.unicode === "A")!, plainAfter = plain.glyphs.find(g => g.unicode === "A")!;
  // Two HH portions contract by 1.3pt each; the final formatting endpoint
  // retains raw PDF widths/tracking, unlike the completed first HH portion.
  const afterShift = first - 2.6 + (11.552 - 11.55) + (1.3 - 1.296);
  assert.ok(Math.abs(after.matrix[4] - plainAfter.matrix[4] - afterShift) < 0.002, `after shift ${after.matrix[4] - plainAfter.matrix[4]}`);
});

for (const route of ["command", "sync"] as const)
it(`preserves tracked table paint and layout advances across cell run boundaries (${route})`, async () => {
  const whole = await convert(await fixture(), route);
  const boundary = '</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="16"/><w:spacing w:val="-40"/><w:u w:val="none"/></w:rPr><w:t xml:space="preserve">';
  for (const isolatedBlank of [false, true]) {
    const text = isolatedBlank ? `HH${boundary}\u00a0${boundary}HH` : `H${boundary}H${boundary}\u00a0HH`;
    const split = await convert(await fixture(text), route);
    assert.equal(split.glyphs.length, whole.glyphs.length);
    for (const [index, glyph] of split.glyphs.entries()) {
      const expected = whole.glyphs[index]!;
      assert.equal(glyph.unicode, expected.unicode);
      assert.equal(glyph.fontName, expected.fontName);
      assert.equal(glyph.fontSize, expected.fontSize);
      assert.equal(glyph.baselineY, expected.baselineY);
      // XML boundaries do not split Writer's matching formatting portion.
      assert.ok(Math.abs(glyph.matrix[4] - expected.matrix[4]) < 1e-9);
    }
  }
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves table source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = await fixture(), previous = new TextEncoder().encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") controller.abort(); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

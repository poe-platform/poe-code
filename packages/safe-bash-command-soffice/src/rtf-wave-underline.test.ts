import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}{\f2 Courier New;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24 `;
const modes = ["command", "sync"] as const;
async function convert(source: string, mode: typeof modes[number] | "file" | "async") {
  const input = new TextEncoder().encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (mode === "command" || mode === "file") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    let stderr = "";
    const errors = {async write(value: Uint8Array) { stderr += new TextDecoder().decode(value); }};
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: errors})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: errors
      });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    output = await readFuseFile(fs, "/output/input.pdf");
  } else {
    const files = new Map([["/input.rtf", input]]);
    const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const [mode, reference] of [["file", "command"], ["async", "sync"]] as const)
it(`preserves RTF wave underline through the ${mode} wrapper`, async () => {
  const source = prefix + String.raw`{\header\pard {\ulwave Header words}\par}{\footer\pard {\ulwave Footer words}\par}\pard {\ulwave Body words}\par}`;
  assert.deepEqual(await convert(source, mode), await convert(source, reference));
});

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2), Arial 12pt/24pt.
for (const mode of modes)
for (const [kind, size, scoped] of [
  ["body", 12, false], ["body", 24, true], ["header", 12, true], ["footer", 24, false]
] as const) it(`renders scoped RTF waves in ${kind}, ${size}pt, resets=${scoped} (${mode})`, async () => {
  const source = (decorated: boolean) => {
    const wave = decorated ? "\\ulwave" : "\\ulwave0", single = decorated ? "\\ul" : "\\ul0";
    const content = `\\f0\\fs${size * 2} ` + (scoped
      ? `A{${wave} B{\\ulwave0 C{${wave} D}E}F\\ulnone G${wave} H{\\plain I}J{${single} K}L}M`
      : `Before {${wave} Two Words} After`);
    return prefix + (kind === "body" ? `\\pard ${content}\\par` : `{\\${kind}\\pard ${content}\\par}\\pard Body\\par`) + "}";
  };
  const actual = await convert(source(true), mode), plain = await convert(source(false), mode);
  // Native Writer starts a new portion when nested single underline returns
  // to a wave. K's Arial hmtx advance is 1366/2048 em, versus 666/1000 in
  // PDF paint. Straight underline keeps K and L in the same portion.
  const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color,
    advance: Number(g.advanceWidth.toFixed(6)),
    matrix: g.matrix.filter((_, i) => i !== 4).map(n => Math.round(n * 1e6) / 1e6)}));
  const single = await convert(source(true).replaceAll("\\ulwave", "\\ul"), mode);
  assert.deepEqual(layout(actual), layout(single), "wave preserves glyph styling, advances and baselines");
  for (const [index, glyph] of actual.glyphs.entries()) {
    // The sync body painter closes a formatting portion on whole layout twips.
    const layoutAdvance = kind === "body" && mode === "sync" ? Math.round(1366 / 2048 * size * 20) / 20 : 1366 / 2048 * size;
    const boundaryAdvance = scoped && glyph.unicode === "L" ? layoutAdvance - 666 / 1000 * size : 0;
    assert.ok(Math.abs(glyph.matrix[4] - single.glyphs[index]!.matrix[4] - boundaryAdvance) < 0.000001, "wave restores boundary precision");
  }
  assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.fontSize, g.baselineY]), plain.glyphs.map(g => [g.unicode, g.fontSize, g.baselineY]));
  assert.equal(plain.paths.length, 0);
  const glyphs = actual.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
  const waves = actual.paths.filter(path => path.segments.some(s => s.kind === "cubic"));
  assert.equal(waves.length, scoped ? 6 : 1, "one continuous wave per selected run");
  const starts = waves.map(path => path.segments[0]!).map(start => glyphs.findIndex(g => "x" in start && Math.abs(g.matrix[4] - start.x) < 0.1));
  assert.deepEqual(starts, scoped ? [1, 3, 5, 7, 9, 11] : [7], "resets restore exactly the selected runs");
  const straight = actual.paths.filter(path => path.segments[1]?.kind === "line");
  assert.equal(straight.length, scoped ? 1 : 0, "nested single underline remains straight");
  for (const path of waves) {
    assert.equal(path.strokeWidth, 0.05);
    const start = path.segments[0]!;
    assert.equal(start.kind, "move");
    if (start.kind !== "move") continue;
    const glyph = glyphs.find(g => Math.abs(g.matrix[4] - start.x) < 0.1)!;
    assert.ok(glyph);
    const delta = size === 24 ? 2.6 : 1.3;
    assert.ok(Math.abs(glyph.baselineY - start.y - delta) < 0.001);
    const lastGlyph = scoped ? glyph : glyphs[15]!;
    const right = lastGlyph.matrix[4] + lastGlyph.advanceWidth;
    const last = path.segments.at(-1)!;
    assert.ok("x" in last && last.x >= right - 0.1 && last.x < right + 2 * delta + 0.1, "finish only the final half-wave, matching WASM");
    for (const [index, segment] of path.segments.slice(1).entries()) {
      assert.equal(segment.kind, "cubic");
      if (segment.kind !== "cubic") continue;
      assert.ok(Math.abs(segment.x1 - (start.x + index * 2 * delta)) < 0.001);
      assert.ok(Math.abs(segment.y1 - start.y) < 0.001);
      assert.ok(Math.abs(segment.x2 - (start.x + (index * 2 + 1) * delta)) < 0.001);
      assert.ok(Math.abs(segment.y2 - (start.y + (index % 2 ? -delta : delta))) < 0.001);
      assert.ok(Math.abs(segment.x - (start.x + (index + 1) * 2 * delta)) < 0.001);
      assert.ok(Math.abs(segment.y - start.y) < 0.001);
    }
  }
});

// Recorded LibreOffice WASM 24.8.8: HH\~HH has three independent
// waves, [149.4,185.8], [184.05,194.45], [190.7,227.1], at 24pt.
for (const mode of modes)
for (const [kind, content, portions] of [
  ["body", "HH HH", [5]],
  ["body", "HH{ }HH", [5]],
  ["body", String.raw`HH\~HH`, [2, 1, 2]],
  ["header", String.raw`HH{\~}HH`, [2, 1, 2]],
  ["footer", String.raw`\~HH\~\~HH\~`, [1, 2, 1, 1, 2, 1]]
] as const)
it(`keeps NBSP wave portions independent in ${kind}: ${content} (${mode})`, async () => {
  const selected = `\\f0\\fs48 Before {\\ulwave ${content}} After`;
  const source = prefix + (kind === "body" ? `\\pard ${selected}\\par` : `{\\${kind}\\pard ${selected}\\par}\\pard Body\\par`) + "}";
  const actual = await convert(source, mode);
  const single = await convert(source.replaceAll("\\ulwave", "\\ul"), mode);
  const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
  assert.deepEqual(layout(actual), layout(single), "painting boundaries preserve glyphs, advances and nonbreaking layout");
  const glyphs = actual.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72)).slice(7);
  const waves = actual.paths.filter(path => path.segments[1]?.kind === "cubic");
  assert.equal(waves.length, portions.length, "only NBSP creates painting boundaries");
  if (portions.length === 3) {
    for (const [index, [left, right]] of [[149.4, 185.8], [184.05, 194.45], [190.7, 227.1]].entries()) {
      const start = waves[index]!.segments[0]!, end = waves[index]!.segments.at(-1)!;
      assert.ok(start.kind === "move" && end.kind === "cubic");
      assert.ok(Math.abs(start.x - left!) < 0.05 && Math.abs(end.x - right!) < 0.05, "recorded WASM portion extents");
    }
  }
  let offset = 0;
  for (const [index, length] of portions.entries()) {
    const path = waves[index]!, start = path.segments[0]!, last = path.segments.at(-1)!;
    assert.ok(start.kind === "move" && last.kind === "cubic");
    const firstGlyph = glyphs[offset]!, lastGlyph = glyphs[offset + length - 1]!;
    // Recorded NBSP selections retain the logical wave origin; ordinary body
    // glyph paint starts one 720dpi pixel to its right. Stories are unchanged.
    const origin = kind === "body" ? 0.1 : 0;
    assert.ok(Math.abs(start.x - (firstGlyph.matrix[4] - origin)) < 0.1, "each wave starts at its logical portion origin");
    assert.ok(Math.abs(start.y - firstGlyph.baselineY + 2.6) < 0.001);
    const right = lastGlyph.matrix[4] + lastGlyph.advanceWidth - origin;
    assert.ok(Math.abs(last.x - (start.x + Math.ceil((right - start.x - 0.001) / 5.2) * 5.2)) < 0.1, "the last half-wave may overlap the next portion");
    assert.equal(path.strokeWidth, 0.05);
    assert.deepEqual(path.strokeColor, firstGlyph.color);
    for (const [curveIndex, curve] of path.segments.slice(1).entries()) {
      assert.ok(curve.kind === "cubic");
      assert.ok(Math.abs(curve.x1 - start.x - curveIndex * 5.2) < 0.001);
      assert.ok(Math.abs(curve.y1 - start.y) < 0.001);
      assert.ok(Math.abs(curve.x2 - start.x - (curveIndex * 2 + 1) * 2.6) < 0.001);
      assert.ok(Math.abs(curve.y2 - start.y - (curveIndex % 2 ? -2.6 : 2.6)) < 0.001, "each portion restarts the upward phase");
      assert.ok(Math.abs(curve.y - start.y) < 0.001);
    }
    offset += length;
  }
});

for (const mode of modes)
for (const kind of ["body", "header", "footer"] as const)
it(`keeps a wavy NBSP phrase on one line in ${kind} (${mode})`, async () => {
  const content = String.raw`\f0\fs48 {\ulwave XXXX HHH\~HHH}`;
  const source = prefix.replace("\\paperw12240", "\\paperw6480")
    + (kind === "body" ? content : `{\\${kind} ${content}\\par}Body`) + "}";
  const actual = await convert(source, mode), single = await convert(source.replaceAll("\\ulwave", "\\ul"), mode);
  const lines = new Map<number, string>();
  for (const glyph of actual.glyphs.filter(g => g.fontSize === 24))
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), ["XXXX", "HHH\u00a0HHH"]);
  assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.matrix.map(n => Math.round(n * 1e6) / 1e6)]),
    single.glyphs.map(g => [g.unicode, g.matrix.map(n => Math.round(n * 1e6) / 1e6)]));
});

it("keeps one wave across a kerned word boundary", async () => {
  const source = prefix + String.raw`\pard Before {\ulwave Two A} After\par}`;
  const actual = await convert(source, "command"), single = await convert(source.replaceAll("\\ulwave", "\\ul"), "command");
  assert.deepEqual(actual.glyphs, single.glyphs);
  const waves = actual.paths.filter(path => path.segments.some(segment => segment.kind === "cubic"));
  const curves = waves.flatMap(path => path.segments.slice(1));
  const first = actual.glyphs.find(glyph => glyph.unicode === "T")!;
  assert.equal(curves.length, 13, "kerning must not add overlapping half-waves");
  for (const [index, curve] of curves.entries()) {
    assert.ok(curve.kind === "cubic");
    assert.ok(Math.abs(curve.x1 - first.matrix[4] - index * 2.6) < 0.001, "continue at the previous half-wave endpoint");
    assert.ok(Math.abs(curve.y2 - (first.baselineY - 1.3) - (index % 2 ? -1.3 : 1.3)) < 0.001, "keep the alternating wave phase across the kerned space");
  }
  assert.equal(waves.length, 1);
});

for (const mode of modes)
for (const kind of ["body", "header", "footer"] as const)
it(`restarts waves on wrapped ${kind} lines (${mode})`, async () => {
  const content = String.raw`\f0\fs24 {\ulwave Wide Wide Wide Wide}\ulnone Plain`;
  const source = prefix.replace("\\paperw12240", "\\paperw4320")
    + (kind === "body" ? content : `{\\${kind} ${content}\\par}Body`) + "}";
  const actual = await convert(source, mode), single = await convert(source.replaceAll("\\ulwave", "\\ul"), mode);
  assert.deepEqual(actual.glyphs.map(g => g.matrix.map(n => Math.round(n * 1000))), single.glyphs.map(g => g.matrix.map(n => Math.round(n * 1000))));
  const waves = actual.paths.filter(p => p.segments[1]?.kind === "cubic");
  assert.ok(waves.length >= 2);
  const baselines = new Set<number>();
  for (const path of waves) {
    const start = path.segments[0]!, end = path.segments.at(-1)!;
    assert.ok(start.kind === "move" && end.kind === "cubic");
    const baseline = start.y + 1.3;
    assert.ok(!baselines.has(baseline), "one wave spans all selected words on a line");
    baselines.add(baseline);
    const glyphs = actual.glyphs.filter(g => Math.abs(g.baselineY - baseline) < 0.001);
    assert.equal(glyphs[0]?.unicode, "W");
    assert.ok(Math.abs(start.x - glyphs[0]!.matrix[4]) < 0.001);
    const last = glyphs.findIndex(g => g.unicode === "P");
    const selected = (last < 0 ? glyphs : glyphs.slice(0, last)).filter(g => g.unicode !== " ");
    const right = selected.at(-1)!.matrix[4] + selected.at(-1)!.advanceWidth
      + (last < 0 ? actual.glyphs.find(g => g.unicode === " ")!.advanceWidth : 0);
    assert.ok(end.x >= right - 0.1 && end.x < right + 2.7);
  }
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves wavy RTF source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(prefix + String.raw`{\ulwave Two Words}}`), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

it("cancels during wave emission without publishing partial output", async t => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(prefix + String.raw`{\ulwave Two Words}}`), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let curves = 0;
  t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.endsWith(" c\n") && ++curves === 1) controller.abort();
    await append.call(this, value);
  });
  await assert.rejects(async () => createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), {name: "AbortError"});
  assert.equal(curves, 1, "path generation stops at its cancellation checkpoint");
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});


// Recorded LibreOffice WASM 24.8.8: a 180pt Arial 24pt body line ends
// at 237.400 (single) / 238.500 (wave) after three retained selected spaces.
for (const mode of modes)
for (const [size, spaces, ending] of [
  [12, 1, "wrap"], [24, 3, "wrap"], [24, 3, "manual"], [24, 3, "paragraph"]
] as const)
it(`retains only automatic body-wrap decoration: ${size}pt, ${spaces} spaces, ${ending} (${mode})`, async () => {
  const source = (underline: string) => prefix.replace("\\paperw12240", `\\paperw${2880 + size * 150}`)
    + `\\dntblnsbdb\\fs${size * 2} ${underline} HHHH HHHH${" ".repeat(spaces)}${ending === "manual" ? "\\line " : ending === "paragraph" ? "\\par " : ""}HHHH}`;
  const plain = await convert(source("\\ulnone"), mode);
  assert.equal(plain.paths.length, 0);
  assert.equal(new Set(plain.glyphs.map(g => g.baselineY)).size, 2);
  for (const underline of ["\\ul", "\\ulwave"]) {
    const actual = await convert(source(underline), mode);
    assert.deepEqual(actual.glyphs, plain.glyphs, "decoration leaves text, fonts and glyph positions unchanged");
    const baseline = actual.glyphs[0]!.baselineY;
    const last = actual.glyphs.filter(g => g.baselineY === baseline && g.unicode !== " ").at(-1)!;
    const space = plain.glyphs.find(g => g.unicode === " ")!.advanceWidth;
    const right = last.matrix[4] + last.advanceWidth + (ending === "wrap" ? space * spaces : 0);
    const paths = actual.paths.filter(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].y - baseline + size * 2.6 / 24) < 0.001);
    const end = paths.at(-1)!.segments.at(-1)!;
    assert.ok("x" in end);
    assert.ok(end.x >= right - 0.1 && end.x < right + (underline === "\\ul" ? 0.1 : size * 5.2 / 24 + 0.1), `${underline}: expected end near ${right}, got ${end.x}`);
  }
});

for (const mode of modes)
for (const underline of ["\\ul", "\\ulwave", "\\ulw"])
it(`honors selected, unselected and differently sized wrap gaps (${underline}, ${mode})`, async () => {
  const source = (control: string) => prefix.replace("\\paperw12240", "\\paperw6480")
    + `\\dntblnsbdb\\fs48 ${control} HHHH HHHH{\\ulnone  }{\\fs24  }{\\ulnone  }HHHH}`;
  const actual = await convert(source(underline), mode);
  const plain = await convert(source("\\ulnone"), mode);
  assert.deepEqual(actual.glyphs, plain.glyphs);
  const baseline = actual.glyphs[0]!.baselineY;
  const last = actual.glyphs.filter(g => g.baselineY === baseline && g.unicode !== " ").at(-1)!;
  const right = last.matrix[4] + last.advanceWidth;
  const space = plain.glyphs.find(g => g.unicode === " ")!.advanceWidth;
  const gap = actual.paths.filter(p => p.segments[0]?.kind === "move" && p.segments[0].x > right);
  assert.equal(gap.length, underline === "\\ulw" ? 0 : 1, "only the selected middle space receives a decoration");
  if (!gap.length) return;
  const start = gap[0]!.segments[0]!, end = gap[0]!.segments.at(-1)!;
  assert.ok(start.kind === "move" && "x" in end);
  assert.ok(Math.abs(start.x - right - space) < 0.001);
  assert.ok(end.x >= right + space * 1.5 - 0.1 && end.x < right + space * 1.5 + (underline === "\\ul" ? 0.1 : 2.7));
  assert.ok(Math.abs(start.y - baseline + 1.3) < 0.001, "gap uses its own 12pt font metrics");
});

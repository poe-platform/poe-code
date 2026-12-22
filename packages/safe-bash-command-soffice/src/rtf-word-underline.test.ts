import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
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
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
    assert.equal(result.exitCode, 0);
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

// Recorded LibreOffice WASM 24.8.8.0.0: word strokes use logical layout
// spans, independently of glyph paint. The existing RTF x origin is 0.1pt lower.
for (const mode of modes) it(`matches recorded RTF body word-stroke spans (${mode})`, async () => {
  const actual = await convert(prefix + "\\pard \\f0\\fs48 Before {\\ulw Two   Words} After\\par}", mode);
  assert.equal(actual.paths.length, 2);
  for (const [index, [left, right]] of [[148.95, 192.95], [224.95, 293.85]].entries()) {
    const line = actual.paths[index]!, [start, end] = line.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - left!) < 0.001, `${start.x} vs ${left}`);
    assert.ok(Math.abs(end.x - right!) < 0.001, `${end.x} vs ${right}`);
    assert.ok(Math.abs(start.y - 694.85) < 0.001);
    assert.equal(end.y, start.y);
    assert.equal(line.strokeWidth, 1.3);
  }
});

// Exact literal PDF stroke origins/widths, recorded with the same WASM build.
// These complete inputs retain the legacy three-space text layout.
for (const mode of modes) for (const [id, starts, widths, y, thickness] of [
  ["arial9", [100.95, 129.45], [16.5, 25.8], 710.55, 0.5],
  ["arial12", [110.55, 148.55], [22, 34.4], 707.45, 0.6],
  ["arial13_5", [115.4, 158.15], [24.7, 38.7], 705.8, 0.7],
  ["calibri12", [106.95, 141.25], [20.1, 31.5], 707.05, 1.2],
  ["calibri24", [141.8, 210.35], [40.2, 63], 694.3, 2.3],
  ["times12", [107.55, 143.5], [21.1, 31], 707.4, 0.7],
  ["courier12", [122.5, 165.7], [21.6, 36], 708.1, 0.8],
  ["arial-bolditalic12", [113.45, 153], [23.5, 37.1], 707.45, 0.6],
  ["times12-repeat", [107.55, 143.5, 177.3, 213.25], [21.1, 31, 21.1, 31], 707.4, 0.7],
  ["times12-split", [107.55, 143.5], [21.1, 31], 707.4, 0.7],
  ["arial12-split", [110.55, 148.55], [22, 34.4], 707.45, 0.6],
  ["arial12-reset", [110.55, 148.55, 216.15, 254.15], [22, 34.4, 22, 34.4], 707.45, 0.6]
] as const) it(`matches recorded RTF word strokes for ${id} (${mode})`, async () => {
  const source = await readFile(new URL(`./fixtures/rtf-word-underline/${id}-word.rtf`, import.meta.url), "utf8");
  const actual = await convert(source, mode);
  assert.equal(actual.paths.length, starts.length);
  for (const [index, line] of actual.paths.entries()) {
    const [start, end] = line.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - (starts[index]! - 0.1)) < 0.001, `${start.x} vs ${starts[index]! - 0.1}`);
    assert.ok(Math.abs(end.x - start.x - widths[index]!) < 0.001, `${end.x - start.x} vs ${widths[index]}`);
    assert.ok(Math.abs(start.y - y) < 0.001);
    assert.equal(end.y, start.y);
    assert.equal(line.strokeWidth, thickness);
    assert.deepEqual(line.strokeColor, actual.glyphs[0]!.color);
  }
});

// Recorded LibreOffice WASM 24.8.8.0.0: Arial 24pt word underlines
// have 1.3pt strokes 2.6pt below the baseline; Courier 12pt uses 0.8/1.9pt.
for (const mode of modes)
for (const [kind, family, size, offset, width, scenario] of [
  ["body", 0, 24, 2.6, 1.3, "spaces"], ["body", 2, 12, 1.9, 0.8, "scopes"],
  ["body", 0, 24, 2.6, 1.3, "wrap"], ["header", 0, 24, 2.6, 1.3, "scopes"],
  ["footer", 2, 12, 1.9, 0.8, "wrap"]
] as const)
it(`renders RTF word-only underline in ${kind}, face ${family}, ${scenario} (${mode})`, async () => {
  const source = (wordOnly: boolean) => {
    const word = wordOnly ? "\\ulw" : "\\ul", single = "\\ul";
    const content = `\\f${family}\\fs${size * 2} ` + (scenario === "scopes"
      ? `A{${word} B C{\\ulnone D E{${word} F G}H I}J K{\\plain L M}N O{${single} P Q}R S\\ulw0 T U}V`
      : `Before {${word} ${scenario === "wrap" ? "Two   Words ".repeat(10).trimEnd() : "Two   Words"}} After`);
    return prefix + (kind === "body" ? `\\pard ${content}\\par` : `{\\${kind}\\pard ${content}\\par}\\pard Body\\par`) + "}";
  };
  const actual = await convert(source(true), mode), continuous = await convert(source(false), mode);
  const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color}));
  assert.deepEqual(layout(actual), layout(continuous), "underlining preserves searchable text and styles");
  // LibreOffice WASM 24.8.8 / converter 2.7.2, LiberationSans: switching
  // between word-only and continuous underline starts new paint portions.
  // Record their native origins in both PDFs, excluding the 0.1pt margin
  // offset, with the same 0.051pt native rounding bound as RTF story tests.
  const nativeOrigins = new Map<number, readonly [number, number]>();
  if (kind === "header" && scenario === "scopes") {
    for (const [text, word, single] of [
      ["P Q", [335.65, 351.226, 357.874], [335.624, 351.2, 357.848]],
      ["R S", [376.55, 393.878, 400.526], [376.496, 393.824, 400.472]],
      ["T U", [416.51, 430.742, 437.39], [416.6, 430.832, 437.48]]
    ] as const) {
      const first = actual.glyphs.findIndex(g => g.unicode === text[0]);
      assert.equal(actual.glyphs.slice(first, first + 3).map(g => g.unicode).join(""), text);
      word.forEach((x, offset) => nativeOrigins.set(first + offset, [x - 0.1, single[offset]! - 0.1]));
    }
  }
  actual.glyphs.forEach((glyph, index) => glyph.matrix.forEach((value, coordinate) => {
    const native = coordinate === 4 ? nativeOrigins.get(index) : undefined;
    if (native) {
      assert.ok(Math.abs(value - native[0]) < 0.051, "word-only underline matches native glyph origins");
      assert.ok(Math.abs(continuous.glyphs[index]!.matrix[coordinate]! - native[1]) < 0.051, "continuous underline matches native glyph origins");
    } else {
      assert.ok(Math.abs(value - continuous.glyphs[index]!.matrix[coordinate]!) < 0.00001, "underlining preserves glyph positions and wrapping");
    }
  }));
  const bodyIndex = actual.glyphs.findIndex((_, index) => actual.glyphs.slice(index, index + 4).map(g => g.unicode).join("") === "Body");
  if (kind !== "body") assert.ok(bodyIndex >= 0);
  const glyphs = actual.glyphs.filter((_, index) => kind === "body" || index < bodyIndex || index >= bodyIndex + 4);
  const expected = scenario === "scopes" ? "ABCDEFGHIJKLMNOPQRSTUV" : "Before" + "TwoWords".repeat(scenario === "wrap" ? 10 : 1) + "After";
  assert.equal(glyphs.filter(g => g.unicode.trim()).map(g => g.unicode).join(""), expected);
  if (scenario === "wrap") assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1, "fixture wraps lines");
  let visible = 0;
  for (const [index, glyph] of glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
        && start.y < glyph.baselineY && start.y > glyph.baselineY - glyph.fontSize / 2;
    });
    const marked = scenario === "scopes"
      ? glyph.unicode.trim() ? "BCFGJKNOPQRSTU".includes(glyph.unicode) : glyphs[index - 1]?.unicode === "P"
      : Boolean(glyph.unicode.trim()) && visible >= 6 && visible < expected.length - 5;
    assert.equal(lines.length, Number(marked), `${glyph.unicode} at ${index}`);
    if (glyph.unicode.trim()) visible++;
    for (const line of lines) {
      assert.equal(line.strokeWidth, width);
      assert.ok(Math.abs(glyph.baselineY - (line.segments[0] as {y: number}).y - offset) < 0.001);
      assert.deepEqual(line.strokeColor, glyph.color);
    }
  }
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line" && start.y === end.y);
    const covered = glyphs.filter(g => Math.abs(g.baselineY - start.y - offset) < 0.001 && g.matrix[4] + g.advanceWidth / 2 > start.x && g.matrix[4] + g.advanceWidth / 2 < end.x);
    assert.ok(covered.length, "every stroke covers visible text");
    if (kind === "body" && scenario !== "scopes") {
      // Both recorded wrapped and single-line Arial inputs use these logical
      // word spans. Wrapping and painted glyph endpoints are separate contracts.
      const word = covered.map(g => g.unicode).join("");
      assert.ok(word === "Two" || word === "Words", word);
      assert.ok(Math.abs(end.x - start.x - (word === "Two" ? 44 : 68.9)) < 0.001);
      continue;
    }
    if (scenario === "scopes" && covered.every(g => "P Q".includes(g.unicode))) continue;
    assert.ok(Math.abs(start.x - covered[0]!.matrix[4]) < 0.001, `stroke ${start.x} starts at ${covered[0]!.matrix[4]} for ${covered.map(g => g.unicode).join("")}`);
    assert.ok(Math.abs(end.x - covered.at(-1)!.matrix[4] - covered.at(-1)!.advanceWidth) < 0.001);
  }
});

// Recorded LibreOffice WASM: ULW is a flag, including with a zero parameter.
for (const mode of modes)
for (const [kind, control] of [["body", "ulw0"], ["header", "ulnone"], ["footer", "plain"]] as const)
it(`preserves word-underline flag and nested ${control} in ${kind} (${mode})`, async () => {
  const content = `\\f0\\fs48 A{\\ulw B{\\${control} C}D}E`;
  const source = prefix + (kind === "body" ? `\\pard ${content}\\par` : `{\\${kind}\\pard ${content}\\par}\\pard body\\par`) + "}";
  const display = await convert(source, mode);
  const glyphs = display.glyphs.filter(g => "ABCDE".includes(g.unicode));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDE");
  for (const glyph of glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = display.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
        && Math.abs(start.y - (glyph.baselineY - 2.6)) < 0.001;
    });
    assert.equal(lines.length, Number((control === "ulw0" ? "BCD" : "BD").includes(glyph.unicode)), glyph.unicode);
  }
});

for (const [mode, reference] of [["file", "command"], ["async", "sync"]] as const)
it(`preserves word-underlined RTF through the ${mode} wrapper`, async () => {
  const source = prefix + String.raw`{\header\pard {\ulw Header words}\par}{\footer\pard {\ulw Footer words}\par}\pard {\ulw Body words}\par}`;
  assert.deepEqual(await convert(source, mode), await convert(source, reference));
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves word-underlined RTF and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(String.raw`{\rtf1 {\ulw Two Words}}`), previous = Uint8Array.of(1, 2, 3);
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

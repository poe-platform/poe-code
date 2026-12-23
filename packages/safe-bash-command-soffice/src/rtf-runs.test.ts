import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

const cases = [
  { name: "mixed runs and paragraph sizes", source: String.raw`{\rtf1\ansi {\b BOLD} plain\par\fs48 LARGE\par}`,
    runs: [["BOLD", 12, true], [" plain", 12, false], ["LARGE", 24, false]] },
  { name: "nested groups, explicit resets and adjacent text", source: String.raw`{\rtf1\fs30\b A{\fs48 B{\b0\fs25 C}D}E\b0 F\plain G\par H}`,
    runs: [["A", 15, true], ["B", 24, true], ["C", 12.5, false], ["D", 24, true], ["E", 15, true], ["F", 15, false], ["GH", 12, false]] },
  { name: "plain control", source: String.raw`{\rtf1 Plain\par Second}`,
    runs: [["PlainSecond", 12, false]] },
  { name: "hidden formatting and UTF-8 offsets", source: String.raw`{\rtf1{\fonttbl{\f0\b\fs80 Hidden;}}  \'e9{\b B}\fs36 C{\*\unknown\fs99\b Hidden}D\plain E  \par End}`,
    runs: [["  é", 12, false], ["B", 12, true], ["CD", 18, false], ["EEnd", 12, false]] }
] as const;

for (const convert of [runSofficeCliSync, runSofficeCli]) for (const { name, source, runs } of cases) {
  it(`preserves RTF ${name} (${convert.name})`, async () => {
    const input = new TextEncoder().encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.fontName]),
      runs.flatMap(([text, size, bold]) => [...text].map(char => [char, size, source.includes("\\fonttbl") ? bold ? "Helvetica-Bold" : "Helvetica" : bold ? "LiberationSerif-Bold" : "LiberationSerif"])));
    assert.deepEqual(files.get("/input.rtf"), original);
  });
}

for (const {name, source, runs} of cases) it(`preserves RTF ${name} through the SafeFS command`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(source);
  await writeFuseFile(fs, "/input.rtf", input);
  const command = createSofficeCommand();
  const result = await command.execute({ command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  const glyphs = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.fontName]),
    runs.flatMap(([text, size, bold]) => [...text].map(char => [char, size, source.includes("\\fonttbl") ? bold ? "Helvetica-Bold" : "Helvetica" : bold ? "LiberationSerif-Bold" : "LiberationSerif"])));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps RTF source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(cases[0].source), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({ command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

it("keeps run offsets across retained pages and separates multiple RTF inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const sources = [String.raw`{\rtf1 ${"a".repeat(4095)}{\b\fs30 \'e9Z}tail\par\fs48 End}`,
    String.raw`{\rtf1 Normal{\b Bold}Again}`];
  for (const [index, source] of sources.entries()) await writeFuseFile(fs, `/${index}.rtf`, new TextEncoder().encode(source));
  const command = createSofficeCommand();
  const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/0.rtf", "/1.rtf"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  const expected = [
    [["a".repeat(4095), 12, false], ["éZ", 15, true], ["tail", 12, false], ["End", 24, false]],
    [["Normal", 12, false], ["Bold", 12, true], ["Again", 12, false]]
  ] as const;
  for (const [index, runs] of expected.entries()) {
    const pdf = PdfDocument.load(await readFuseFile(fs, `/${index}.pdf`));
    const glyphs = Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat();
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.fontName]),
      runs.flatMap(([text, size, bold]) => [...text].map(char => [char, size, bold ? "LiberationSerif-Bold" : "LiberationSerif"])));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${index}.rtf`)), sources[index]);
  }
});

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, body, expected] of [
    ["serif fixture", String.raw`\f0\fs24 Font marker`, [["Font marker", "LiberationSerif"]]],
    ["mono fixture", String.raw`\f1\fs24 Font marker`, [["Font marker", "LiberationMono"]]],
    ["scoped selections", String.raw`\f0 Wi{\f1 Wi{\f2 Wi}Wi}Wi\f2 Wi`, [["Wi", "LiberationSerif"], ["Wi", "LiberationMono"], ["Wi", "LiberationSans"], ["Wi", "LiberationMono"], ["Wi", "LiberationSerif"], ["Wi", "LiberationSans"]]],
    ["default and plain reset", String.raw`Wi{\f1 Wi\plain\kerning0 Wi}Wi`, [["Wi", "LiberationSerif"], ["Wi", "LiberationMono"], ["WiWi", "LiberationSerif"]]]
  ] as const) it(`preserves RTF font families and advances: ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Courier New;}{\f2 Arial;}}\kerning0 ${body}\par}`);
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), input);
    }
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => [...text].map(char => [char, font])));
    // Disable pair kerning to isolate embedded fallback widths: W/i distinguish proportional serif/sans and fixed pitch.
    for (let index = 0; index < glyphs.length - 1; index++) {
      const glyph = glyphs[index]!;
      if (glyph.unicode !== "W" && glyph.unicode !== "i") continue;
      const width = glyph.fontName === "LiberationMono" ? 600 : glyph.unicode === "W" ? 944 : glyph.fontName === "LiberationSerif" ? 278 : 222;
      // Remove only the body device origin before the existing width check.
      const logicalX = (x: number) => Math.round((x - 0.1) * 1e9) / 1e9;
      assert.ok(Math.abs(logicalX(glyphs[index + 1]!.matrix[4]) - logicalX(glyph.matrix[4]) - width * 12 / 1000) < 0.02);
    }
  });
}

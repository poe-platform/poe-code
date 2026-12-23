import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, source, runs] of [
    ["scoped underline", String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 Plain {\ul Underlined} plain\par}`, [["Plain ", false], ["Underlined", true], [" plain", false]]],
    ["nested groups and ul0/ulnone", String.raw`{\rtf1\ul A{\ul0 B{\ul C}D}E\ulnone F\ul1 G\ul0 H}`, [["A", true], ["B", false], ["C", true], ["D", false], ["E", true], ["F", false], ["G", true], ["H", false]]],
    ["mixed styles and plain reset", String.raw`{\rtf1{\colortbl;\red255;}A{\ul B{\b\i\fs30\cf1 C}{\plain D}E}F}`, [["A", false], ["B", true], ["C", true], ["D", false], ["E", true], ["F", false]]],
    ["escaped text and hidden state", String.raw`{\rtf1{\*\unknown\ul Hidden}A{\ul \'e9\{\}\\}B}`, [["A", false], ["é{}\\", true], ["B", false]]]
  ] as const) it(`preserves RTF ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(source), original = input.slice();
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const {glyphs, paths} = PdfDocument.load(output).getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(([text]) => text).join(""));
    const marked = runs.flatMap(([text, underline]) => [...text].map(() => underline));
    const strokes = paths.filter(path => path.strokeColor);
    assert.equal(strokes.length, runs.filter(([, underline]) => underline).length);
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.equal(stroke.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      const covered = glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > start.x && g.matrix[4] + g.advanceWidth / 2 < end.x);
      assert.ok(covered.length > 0);
      const first = covered[0]!, last = covered.at(-1)!;
      assert.ok(Math.abs(start.x - first.matrix[4]) < 0.001);
      assert.ok(Math.abs(end.x - last.matrix[4] - last.advanceWidth) < 0.001);
      assert.ok(start.y < first.baselineY);
      assert.deepEqual(stroke.strokeColor, first.color);
      assert.ok(covered.every(g => marked[glyphs.indexOf(g)]));
    }
    for (const [index, glyph] of glyphs.entries()) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      assert.equal(strokes.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && x > start.x && x < end.x;
      }).length, marked[index] ? 1 : 0);
    }
    if (name === "mixed styles and plain reset") {
      assert.equal(glyphs[2]!.fontName, "LiberationSerif-BoldItalic");
      assert.equal(glyphs[2]!.fontSize, 15);
      assert.deepEqual(glyphs[2]!.color, {r: 1, g: 0, b: 0});
      assert.equal(glyphs[3]!.fontName, "LiberationSerif");
      assert.equal(glyphs[3]!.fontSize, 12);
    }
  });
}

for (const underline of ["ul", "uldb"])
for (const failure of ["output limit", "cancellation"] as const) it(`preserves ${underline} RTF source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(String.raw`{\rtf1 Plain {\${underline} Underlined} plain}`), previous = Uint8Array.of(1, 2, 3);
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

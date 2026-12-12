import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";

async function convert(kind: string, spaces: number, underline: string, mode: string) {
  const source = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\dntblnsbdb\paperw12240\paperh15840\margl1440\margr7200\margt1440\margb1440\headery720\footery720 {${"\\" + kind} \pard\f0\fs48 ${underline}HHHH HHHH${" ".repeat(spaces)}HHHH\par}\pard\f0\fs24 Body\par}`;
  const input = new TextEncoder().encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (mode === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally { await fs.destroy(); }
  }
  return PdfDocument.load(output).getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2): the three-space
// automatic-wrap underline ends at 237.400pt; its wave ends at 238.500pt.
// The Arial space advance is 6.672pt. Do not apply explicit-break trimming here.
for (const mode of ["command", "sync"]) for (const kind of ["header", "footer"])
for (const spaces of [1, 3]) for (const underline of ["ul", "ulwave"]) {
  it(`retains the ${kind} wrap-space ${underline} with ${spaces} spaces (${mode})`, async () => {
    const actual = await convert(kind, spaces, `\\${underline} `, mode);
    const plain = await convert(kind, spaces, "", mode);
    assert.deepEqual(actual.glyphs, plain.glyphs, "decoration must not change any glyph or its placement");
    assert.equal(plain.paths.length, 0);
    const glyphs = actual.glyphs.filter(g => g.unicode === "H");
    assert.equal(glyphs.length, 12);
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 2);
    assert.equal(glyphs[0]!.matrix[4], 72);
    assert.equal(glyphs[8]!.matrix[4], 72, "the next line starts at the original margin");
    assert.equal(actual.paths.length, 2);
    const first = actual.paths[0]!, end = first.segments.at(-1)!;
    assert.ok("x" in end);
    const expected = 237.4 - (3 - spaces) * 6.672;
    if (underline === "ul") assert.ok(Math.abs(end.x - expected) < 0.2, `${end.x} vs ${expected}`);
    else {
      assert.ok(end.x >= expected - 0.2 && end.x < expected + 5.2, `${end.x} must cover ${expected}`);
      if (spaces === 3) assert.ok(Math.abs(end.x - 238.5) < 0.2);
    }
  });
}

for (const alignment of ["left", "center", "right", "both"] as const) {
  it(`keeps ${alignment} wrap glyph positions when underlining`, () => {
    const render = (underline: boolean) => {
      const lines = new DocxStoryLines(180, 100);
      lines.alignment = alignment;
      lines.add("HHHH HHHH   HHHH\n", {size: 24, fontFamily: "Helvetica", underline});
      return lines.lines.map(line => line.runs.map(run => "text" in run ? {text: run.text, x: run.x} : run));
    };
    assert.deepEqual(render(true), render(false));
  });
}

for (const text of ["HHHH HHHH   \nHHHH\n", "HHHH HHHH   ", "HHHH\u00a0HHHH\u00a0HHHH\n"]) {
  it(`does not invent a wrap-space width for ${JSON.stringify(text)}`, () => {
    const lines = new DocxStoryLines(180, 100);
    lines.add(text, {size: 24, underline: true});
    if (!text.endsWith("\n")) lines.endLine();
    assert.ok(lines.lines.flatMap(line => line.runs).every(run => !("breakSpace" in run)));
  });
}

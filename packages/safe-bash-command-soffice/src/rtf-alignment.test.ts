import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

const fixture = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 \qc Centered marker\par}`;

for (const mode of ["sync", "async", "command"] as const) {
  async function convert(...sources: string[]) {
    const inputs = sources.map(source => new TextEncoder().encode(source));
    const paths = inputs.map((_, index) => `/${index}.rtf`);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", ...paths];
    let outputs: Uint8Array[];
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const [index, input] of inputs.entries()) await writeFuseFile(fs, paths[index]!, input);
        let diagnostic = "";
        const command = createSofficeCommand();
        const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}
        });
        assert.equal(result.exitCode, 0, diagnostic);
        for (const [index, input] of inputs.entries()) assert.deepEqual(await readFuseFile(fs, paths[index]!), input);
        outputs = await Promise.all(inputs.map((_, index) => readFuseFile(fs, `/output/${index}.pdf`)));
      } finally { await fs.destroy(); }
    } else {
      const files = new Map(inputs.map((input, index) => [paths[index]!, input]));
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      for (const [index, input] of inputs.entries()) assert.deepEqual(files.get(paths[index]!), input);
      outputs = inputs.map((_, index) => files.get(`/output/${index}.pdf`)!);
    }
    return outputs.map(output => {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = new Map<number, (typeof glyphs)[number][]>();
      for (const glyph of glyphs) {
        if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
        lines.get(glyph.baselineY)!.push(glyph);
      }
      return [...lines.values()];
    });
  }

  it(`centers the supplied RTF paragraph without changing its text or font (${mode})`, async () => {
    const line = (await convert(fixture))[0]![0]!;
    assert.equal(line.map(g => g.unicode).join(""), "Centered marker");
    assert.ok(line.every(g => g.fontSize === 12 && g.fontName === "Helvetica"));
    assert.ok(Math.abs((line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 - 306) < 0.02);
    // The supplied LibreOffice WASM PDF starts at 261.1 pt (Arial 12).
    assert.ok(Math.abs(line[0]!.bbox[0] - 261.1) < 0.2);
  });

  it(`retains RTF paragraph alignment, resets and group scope (${mode})`, async () => {
    const [lines] = await convert(String.raw`{\rtf1 Before\par\qc Center\par Inherited\par\ql Left\par{\qc Group\par}After\par\qc\b Bold\plain Plain\par\pard Reset\par{\*\unknown\qc Hidden}Visible\par Late\qc\par\ql End}`);
    const expected = ["Before", "Center", "Inherited", "Left", "Group", "After", "BoldPlain", "Reset", "Visible", "Late", "End"];
    assert.deepEqual(lines!.map(line => line.map(g => g.unicode).join("")), expected);
    for (const [index, line] of lines!.entries()) {
      const centered = [1, 2, 4, 6, 9].includes(index);
      const actual = centered ? (line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 : line[0]!.bbox[0];
      assert.ok(Math.abs(actual - (centered ? 306 : 72)) < 0.02, `${expected[index]}: ${actual}`);
    }
    assert.ok(lines![6]!.slice(0, 4).every(g => g.fontName === "Helvetica-Bold"));
    assert.ok(lines![6]!.slice(4).every(g => g.fontName === "Helvetica"));
  });

  it(`centers wrapped RTF runs within asymmetric margins and isolates inputs (${mode})`, async () => {
    const text = Array(24).fill("wrapping").join(" ");
    const [lines, ordinary] = await convert(String.raw`{\rtf1\margl1800\margr600\qc {\b Bold} ${text}}`, String.raw`{\rtf1 Ordinary}`);
    assert.ok(lines!.length > 1);
    assert.equal(lines!.map(line => line.map(g => g.unicode).join("")).join(" "), `Bold ${text}`);
    for (const line of lines!) assert.ok(Math.abs((line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 - 336) < 0.02);
    assert.equal(ordinary![0]![0]!.bbox[0], 72);
  });
}

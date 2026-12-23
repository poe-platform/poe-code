import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

const fixture = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 \qc Centered marker\par}`;

// Writer uses an inclusive twip boundary and rounds widths to twips: the
// painted right edge can differ by 0.075 pt, and the center by half that.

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

  // Both renderers cover layout; the async adapter retains resets and group scope.
  if (mode !== "async") it(`centers the supplied RTF paragraph without changing its text or font (${mode})`, async () => {
    const line = (await convert(fixture))[0]![0]!;
    assert.equal(line.map(g => g.unicode).join(""), "Centered marker");
    assert.ok(line.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    assert.ok(Math.abs((line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 - 306) < 0.04);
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
      assert.ok(Math.abs(actual - (centered ? 306 : 72.1)) < (centered ? 0.04 : 0.02), `${expected[index]}: ${actual}`);
    }
    assert.ok(lines![6]!.slice(0, 4).every(g => g.fontName === "LiberationSerif-Bold"));
    assert.ok(lines![6]!.slice(4).every(g => g.fontName === "LiberationSerif"));
  });

  if (mode !== "async") it(`right-aligns RTF paragraphs with left and center controls (${mode})`, async () => {
    const [lines] = await convert(String.raw`{\rtf1\qr Target\par\ql Target\par\qc Target\par\qr Right\par Inherited\par{\ql Group\par}Restored\par\pard Reset}`);
    assert.deepEqual(lines!.map(line => line.map(g => g.unicode).join("")),
      ["Target", "Target", "Target", "Right", "Inherited", "Group", "Restored", "Reset"]);
    for (const index of [0, 3, 4, 6]) assert.ok(Math.abs(lines![index]!.at(-1)!.bbox[2] - 540) < 0.08);
    for (const index of [1, 5, 7]) assert.equal(lines![index]![0]!.bbox[0], 72.1);
    const center = lines![2]!;
    assert.ok(Math.abs((center[0]!.bbox[0] + center.at(-1)!.bbox[2]) / 2 - 306) < 0.04);
    assert.deepEqual(lines![0]!.map(g => [g.unicode, g.fontName, g.fontSize]),
      lines![1]!.map(g => [g.unicode, g.fontName, g.fontSize]));
  });

  if (mode !== "async") it(`right-aligns every wrapped RTF line within asymmetric margins (${mode})`, async () => {
    const text = Array(24).fill("wrapping").join(" ");
    const [lines, ordinary] = await convert(String.raw`{\rtf1\margl1800\margr600\qr {\b Bold} ${text}}`, String.raw`{\rtf1 Ordinary}`);
    assert.ok(lines!.length > 1);
    assert.equal(lines!.map(line => line.map(g => g.unicode).join("")).join(" "), `Bold ${text}`);
    // WASM serif right edges are 581.95, 581.95, 582.05pt. Preserve the
    // independently observed 0.1pt source placement residual explicitly.
    assert.equal(lines!.length, 3);
    for (const [i, line] of lines!.entries()) assert.ok(Math.abs(line.at(-1)!.bbox[2] - ([581.95, 581.95, 582.05][i]! - 0.1)) < 0.08);
    assert.equal(ordinary![0]![0]!.bbox[0], 72.1);
  });

  if (mode !== "async") it(`centers wrapped RTF runs within asymmetric margins and isolates inputs (${mode})`, async () => {
    const text = Array(24).fill("wrapping").join(" ");
    const [lines, ordinary] = await convert(String.raw`{\rtf1\margl1800\margr600\qc {\b Bold} ${text}}`, String.raw`{\rtf1 Ordinary}`);
    assert.ok(lines!.length > 1);
    assert.equal(lines!.map(line => line.map(g => g.unicode).join("")).join(" "), `Bold ${text}`);
    // Reference serif centers include the final line's twip rounding;
    // the separate source origin residual remains 0.1pt on every line.
    assert.equal(lines!.length, 3);
    for (const [i, line] of lines!.entries()) assert.ok(Math.abs((line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 - ([336, 336, 336.05][i]! - 0.1)) < 0.04);
    assert.equal(ordinary![0]![0]!.bbox[0], 72.1);
  });
}

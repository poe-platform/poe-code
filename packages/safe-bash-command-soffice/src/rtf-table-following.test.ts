import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// LibreOffice WASM 24.8.8.0.0: the final row and following paragraph use
// the same 11.5/13.8/27.6pt pitch as ordinary 10/12/24pt Arial lines.
// The file adapter retains unequal columns and an authored gap on the shared renderer.
for (const mode of ["command", "file"] as const)
for (const [size, pitch, widths, before] of [
  [10, 11.5, [144], 0], [24, 27.6, [144], 18],
  [12, 13.8, [144, 144], 0], [10, 11.5, [144, 144], 18],
  [24, 27.6, [72, 216], 0], [12, 13.8, [72, 216], 18]
] as const) {
  if (mode === "file" && !(size === 12 && widths[0] === 72 && before === 18)) continue;
  it(`flows from RTF table widths ${widths} into ${size}pt prose with ${before}pt authored space (${mode})`, async () => {
    const rows = widths.length;
    let edge = 0;
    const row = String.raw`\trowd\trgaph0\trleft0` + widths.map(width => `\\cellx${(edge += width) * 20}`).join("") +
      String.raw`\pard\intbl ` + String.raw`Cell\cell `.repeat(widths.length) + String.raw`\row`;
    const source = new TextEncoder().encode(String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}\f0` +
      `\\fs${size * 2} ` + row.repeat(rows) + `\\pard\\sb${before * 20} After table\\par\\pard Next paragraph\\par}`);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let output: Uint8Array;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", source);
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), ...io
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
      output = await readFuseFile(fs, "/input.pdf");
    } finally { await fs.destroy(); }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Cell".repeat(rows * widths.length) + "After tableNext paragraph");
    const lastRow = glyphs[(rows - 1) * widths.length * 4]!, after = glyphs[rows * widths.length * 4]!, next = glyphs[rows * widths.length * 4 + 11]!;
    assert.ok(Math.abs(lastRow.baselineY - after.baselineY - pitch - before) < 0.2,
      `table exit distance ${lastRow.baselineY - after.baselineY} != ${pitch + before}`);
    assert.ok(Math.abs(after.baselineY - next.baselineY - pitch) < 0.2,
      `following paragraph pitch ${after.baselineY - next.baselineY} != ${pitch}`);
    assert.ok(glyphs.every(glyph => glyph.fontSize === size));
  });
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import fontkit from "@pdf-lib/fontkit";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { calcFonts } from "./calc-fonts.js";
import { createSofficeCommand, runSofficeCli } from "./index.js";

for (const family of ["Courier New", "COURIER", "Liberation Mono", "monospace"]) {
  for (const bold of [false, true]) for (const italic of [false, true]) {
    it(`resolves fixed-width ${family} (bold=${bold}, italic=${italic})`, async () => {
      const bytes = await calcFonts.resolve({ family, bold, italic, maxBytes: Infinity, signal: new AbortController().signal });
      const font = fontkit.create(bytes!);
      assert.equal(new Set(font.layout("iWm. 012").positions.map(position => position.xAdvance)).size, 1);
      assert.ok(font.postscriptName);
      assert.ok(font.postscriptName.includes("LiberationMono"));
      assert.equal(font.postscriptName.includes("Bold"), bold);
      assert.equal(font.postscriptName.includes("Italic"), italic);
    });
  }
}

// LibreOffice core (MPL-2.0), tdf88782_AutofillLinearNumbersInMergedCells.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, with only Default's
// font-family/font-name changed from Calibri to Courier New (still 11pt).
it("renders monospaced ODS text and explicit sans overrides identically through both APIs", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/merged-autofill-mono.ods", import.meta.url)));
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
    const files = new Map<string, Uint8Array>([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "buffered" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    assert.deepEqual(route === "buffered" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    // H39 is a nonzero General value (9.99200722162641E-016), too narrow for scientific notation.
    const overflow = glyphs.filter(glyph => glyph.unicode === "#");
    assert.equal(overflow.map(glyph => glyph.unicode).join(""), "###");
    assert.ok(overflow.every(glyph => glyph.matrix[4] > 280 && glyph.matrix[4] < 303 && Math.abs(glyph.baselineY - 176.587) < 0.01));
    const mono = glyphs.filter(glyph => glyph.fontName?.includes("LiberationMono"));
    assert.ok(mono.length > 30);
    assert.ok(mono.every(glyph => glyph.fontSize === 11));
    // Compare actual PDF glyph origins, not ink bounding boxes or font names alone.
    const line = mono.filter(glyph => glyph.baselineY === mono[0]!.baselineY);
    assert.ok(line.length > 10);
    const advances = line.slice(1).map((glyph, index) => glyph.matrix[4] - line[index]!.matrix[4]);
    assert.ok(advances.every(advance => Math.abs(advance - advances[0]!) < 0.001), JSON.stringify(advances));
    assert.ok(advances[0]! > 6);
    const rows = [...new Set(glyphs.map(glyph => glyph.baselineY))]
      .map(y => glyphs.filter(glyph => glyph.baselineY === y));
    const override = rows.find(row => row.map(glyph => glyph.unicode).join("").startsWith("Select the yellow cells"))!;
    assert.ok(override.slice(0, "Select the yellow cells J12:K14".length)
      .every(glyph => glyph.fontName?.includes("LiberationSans")));
    assert.ok(override.some(glyph => glyph.fontName?.includes("LiberationMono")));
  }
});

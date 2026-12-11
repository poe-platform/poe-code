import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "command"] as const) {
  async function convert(controls: string, text = "{\\b Bold} plain") {
    const source = new TextEncoder().encode(`{\\rtf1${controls} ${text}}`);
    let output: Uint8Array;
    if (mode === "sync") {
      const files = new Map([["/input.rtf", source]]);
      const result = runSofficeCliSync(["--convert-to", "pdf", "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.rtf"), source);
      output = files.get("/input.pdf")!;
    } else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", source);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
      output = await readFuseFile(fs, "/input.pdf");
    }
    return PdfDocument.load(output);
  }
  it(`honors RTF margin positions and preserves default formatting (${mode})`, async () => {
    const ordinary = (await convert("")).getPage(0).evaluateDisplayList().glyphs;
    const inch = (await convert(String.raw`\margl1440\margt1440`)).getPage(0).evaluateDisplayList().glyphs;
    const two = (await convert(String.raw`\margl2880\margt2880`)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(ordinary[0]!.matrix[4], 54);
    assert.equal(inch[0]!.matrix[4], 72);
    assert.equal(two[0]!.matrix[4] - inch[0]!.matrix[4], 72);
    assert.equal(inch[0]!.matrix[5] - two[0]!.matrix[5], 72);
    assert.deepEqual(two.map(g => [g.unicode, g.fontSize, g.fontName]), ordinary.map(g => [g.unicode, g.fontSize, g.fontName]));
    const hidden = (await convert(String.raw`{\*\unknown\margl2880}\margl0`)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(hidden[0]!.matrix[4], 0);
  });
  it(`uses RTF right and bottom margins for wrapping and pagination (${mode})`, async () => {
    const text = "word ".repeat(160);
    const wide = await convert(String.raw`\margl1440\margr1440\margt1440\margb1440`, text);
    const narrow = await convert(String.raw`\margl1440\margr7200\margt1440\margb10080`, text);
    assert.equal(wide.pageCount, 1);
    assert.ok(narrow.pageCount > 1);
    for (let page = 0; page < narrow.pageCount; page++) {
      const glyphs = narrow.getPage(page).evaluateDisplayList().glyphs;
      assert.ok(glyphs.every(g => g.matrix[4] >= 72 && g.matrix[4] < 252));
      assert.ok(glyphs.every(g => g.matrix[5] >= 504));
    }
    assert.ok(new Set(narrow.getPage(0).evaluateDisplayList().glyphs.map(g => g.matrix[5])).size >
      new Set(wide.getPage(0).evaluateDisplayList().glyphs.map(g => g.matrix[5])).size);
  });
}

it("keeps retained margins separate across inputs and repeated sources", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, controls] of [["one", String.raw`\margl1441`], ["two", String.raw`\margl2880`], ["default", ""]])
    await writeFuseFile(fs, `/${name}.rtf`, new TextEncoder().encode(`{\\rtf1${controls} Text}`));
  const command = createSofficeCommand();
  const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/one.rtf", "/two.rtf", "/default.rtf", "/one.rtf"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  for (const [name, left] of [["one", 72.05], ["two", 144], ["default", 54]] as const) {
    const glyph = PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`)).getPage(0).evaluateDisplayList().glyphs[0]!;
    assert.equal(glyph.matrix[4], left);
  }
});

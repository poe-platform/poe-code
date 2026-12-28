import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { evalSyncWkhtmltopdf, wkhtmltopdfCommands } from "../../src/commands/wkhtmltopdf/index.js";

const input = new TextEncoder().encode("<pre>A\tB\nAAAA<span>&#9;</span>B</pre>");

function checkTabs(bytes: Uint8Array) {
  const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
  const origin = glyphs.find(glyph => glyph.unicode === "A")!.matrix[4];
  const stops = glyphs.filter(glyph => glyph.unicode === "B");
  assert.equal(stops.length, 2);
  for (const glyph of stops) assert.ok(Math.abs(glyph.matrix[4] - origin - 8 * 5.7) < 0.002);
  assert.ok(stops[0]!.baselineY > stops[1]!.baselineY);
}

test("bundled wkhtmltopdf renders preformatted tabs through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
    const result = await shell.exec("wkhtmltopdf -q --disable-smart-shrinking /input.html /output.pdf");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    checkTabs(await readFuseFile(fs, "/output.pdf"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled synchronous wkhtmltopdf uses the same tab stops", () => {
  let output: Uint8Array | undefined;
  const result = evalSyncWkhtmltopdf(input, ["--disable-smart-shrinking", "-", "/output.pdf"], undefined, (path, bytes) => {
    assert.equal(path, "/output.pdf");
    output = bytes;
    return true;
  });
  assert.equal(result, "");
  assert.ok(output);
  checkTabs(output);
});

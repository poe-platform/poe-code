import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { evalSyncWkhtmltopdf, wkhtmltopdfCommands } from "../../src/commands/wkhtmltopdf/index.js";

const input = new TextEncoder().encode('<svg width="160" height="80"><rect x="10" y="10" width="40" height="20"/></svg>');

function checkRectangle(bytes: Uint8Array, zoom: number) {
  const display = PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
  const rectangles = display.paths.flatMap(path => path.segments).filter(segment => segment.kind === "rect");
  assert.equal(rectangles.length, 1);
  assert.equal(rectangles[0]!.width, 30 * zoom);
  assert.equal(rectangles[0]!.height, 15 * zoom);
}

test("bundled wkhtmltopdf converts SVG pixels to points before shell zoom", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const zoom of [1, 1.5]) {
      const result = await shell.exec(`wkhtmltopdf -q --disable-smart-shrinking --zoom ${zoom} /input.html /output.pdf`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      checkRectangle(await readFuseFile(fs, "/output.pdf"), zoom);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled synchronous wkhtmltopdf converts SVG pixels to points before zoom", () => {
  for (const zoom of [1, 1.5]) {
    let output: Uint8Array | undefined;
    const result = evalSyncWkhtmltopdf(input, ["--disable-smart-shrinking", "--zoom", String(zoom), "-", "/output.pdf"], undefined, (path, bytes) => {
      assert.equal(path, "/output.pdf");
      output = bytes;
      return true;
    });
    assert.equal(result, "");
    assert.ok(output);
    checkRectangle(output, zoom);
  }
});

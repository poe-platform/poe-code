import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

async function render(html: string, args: string[], sdk: boolean) {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(html);
  await writeFuseFile(fs, "/input.html", input);
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  const diagnostics: Uint8Array[] = [];
  const context = {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", memoryBudget,
    signal: new AbortController().signal,
    args: ["--quiet", "--disable-smart-shrinking", "--page-width", "300pt", "--page-height", "300pt",
      "--margin-top", "20pt", "--margin-bottom", "20pt", "--margin-left", "20pt", "--margin-right", "20pt",
      ...args, "/input.html", "/out.pdf"],
    stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } },
  };
  const result = sdk ? await runWkhtmltopdf(context) : await createWkhtmltopdfCommand().execute(context);
  assert.equal(result.exitCode, 0, Buffer.concat(diagnostics).toString());
  assert.equal(diagnostics.length, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.equal(memoryBudget.liveBytes, 0);
  return PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.002, `${actual} != ${expected}`);
}

for (const sdk of [false, true]) {
  for (const args of [[], ["--grayscale"], ["--zoom", "1.5"]]) {
    test(`SVG CSS-pixel geometry through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const zoom = args.includes("--zoom") ? 1.5 : 1;
      // Native wkhtmltopdf 0.12.6 measures this 40x20 CSS-pixel rectangle as
      // 30x15 PDF points, or 45x22.5 points at zoom 1.5 (72pt/in, 96px/in).
      const svg = '<svg width="160" height="80"><rect x="10" y="10" width="40" height="20"/><text x="24" y="48">SVG</text></svg>';
      const doc = await render(svg + svg, args, sdk);
      assert.equal(doc.pageCount, 1);
      const page = doc.getPage(0);
      assert.deepEqual(page.getSize(), { width: 300, height: 300 });
      const display = page.evaluateDisplayList();
      const rectangles = display.paths.flatMap(path => path.segments).filter(segment => segment.kind === "rect");
      assert.equal(rectangles.length, 2);
      for (const [i, rect] of rectangles.entries()) {
        near(rect.width, 30 * zoom);
        near(rect.height, 15 * zoom);
        near(rect.x, 20 + 7.5 * zoom);
        near(rect.y, 280 - (22.5 + i * 68) * zoom);
      }
      const labels = display.glyphs.filter(glyph => glyph.unicode === "S");
      assert.equal(labels.length, 2);
      for (const [i, glyph] of labels.entries()) {
        near(glyph.matrix[4], 20 + 18 * zoom);
        near(glyph.baselineY, 280 - (36 + i * 68) * zoom);
      }
    });
  }

  test(`SVG CSS-pixel viewport height controls pagination through ${sdk ? "SDK" : "command"}`, async () => {
    const svg = '<svg width="160" height="160"><rect x="10" y="10" width="40" height="20"/></svg>';
    const doc = await render(svg.repeat(3), [], sdk);
    assert.equal(doc.pageCount, 2);
    assert.deepEqual([0, 1].map(index => doc.getPage(index).evaluateDisplayList().paths.length), [2, 1]);
  });
}

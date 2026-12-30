import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, renderDisplayListToBitmap } from "@poe-code/pdf-ast";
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
    test(`SVG text ink stays inside its viewport through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const scale = 72 / 96 * (args.includes("--zoom") ? 1.5 : 1);
      const pageArgs = ["--page-width", "400pt", "--page-height", "400pt",
        "--margin-top", "100pt", "--margin-bottom", "100pt", "--margin-left", "100pt", "--margin-right", "100pt", ...args];
      let insideInk = 0;
      // Native wkhtmltopdf 0.12.6.1 (patched Qt), MuPDF 1.23.10 at 144 dpi:
      // default H ink counts: inside 123, crossing right/left/top/bottom
      // 58/67/42/87; outside text and zero viewports are blank.
      // Compare containment and partial visibility, not font raster equality.
      for (const [name, x, y, width, height, visibility] of [
        ["inside", 24, 24, 80, 40, "full"],
        ["outside right", 200, 24, 80, 40, "blank"],
        ["outside left", -80, 24, 80, 40, "blank"],
        ["outside bottom", 24, 100, 80, 40, "blank"],
        ["outside top", 24, -80, 80, 40, "blank"],
        ["crossing right", 76, 24, 80, 40, "partial"],
        ["crossing left", -4, 24, 80, 40, "partial"],
        ["crossing top", 24, 4, 80, 40, "partial"],
        ["crossing bottom", 24, 44, 80, 40, "partial"],
        ["zero width", 24, 24, 0, 40, "blank"],
        ["zero height", 24, 24, 80, 0, "blank"],
      ] as const) {
        const doc = await render(`<style>body { margin: 0; padding: 0; }</style><svg width="${width}" height="${height}"><text x="${x}" y="${y}">H</text></svg>`, pageArgs, sdk);
        const bitmap = renderDisplayListToBitmap(doc.getPage(0).evaluateDisplayList(), { scale: 2 });
        let ink = 0;
        for (let py = 0; py < bitmap.height; py++) for (let px = 0; px < bitmap.width; px++) {
          if (bitmap.data[(py * bitmap.width + px) * 4]! >= 200) continue;
          ink++;
          assert.ok(px >= 200 && px < 200 + width * scale * 2 && py >= 200 && py < 200 + height * scale * 2,
            `${name}: ink outside viewport at ${px},${py}`);
        }
        if (visibility === "blank") assert.equal(ink, 0, name);
        else {
          assert.ok(ink > 0, `${name}: visible ink retained`);
          if (visibility === "full") insideInk = ink;
          else assert.ok(ink < insideInk, `${name}: only part of the glyph remains`);
        }
      }
    });

    test(`SVG clipping leaves neighboring document text visible through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const doc = await render('<p>Before</p><svg width="80" height="40"><text x="24" y="24">H</text></svg><p>After</p>', args, sdk);
      const display = doc.getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeHAfter");
      for (const glyph of display.glyphs.filter(glyph => glyph.unicode !== "H")) {
        assert.equal(glyph.clipRect, undefined);
        assert.equal(glyph.clipPaths?.length ?? 0, 0);
      }
      const bitmap = renderDisplayListToBitmap(display, { scale: 2 });
      const after = display.glyphs.find(glyph => glyph.unicode === "A")!;
      const row = Math.floor((display.height - after.baselineY) * 2);
      assert.ok(bitmap.data.slice((row - 10) * bitmap.width * 4, row * bitmap.width * 4).some(value => value < 200));
    });

    // Native wkhtmltopdf 0.12.6 (patched Qt), rasterized by Poppler at
    // 96 dpi: crossing edges retain 10x10 pixels, outside shapes are blank,
    // and the covering shape retains exactly the 80x40-pixel viewport.
    for (const { name, shape, visible } of [
      { name: "right", shape: [70, 10, 20, 10], visible: [70, 10, 10, 10] },
      { name: "left", shape: [-10, 10, 20, 10], visible: [0, 10, 10, 10] },
      { name: "top", shape: [10, -10, 10, 20], visible: [10, 0, 10, 10] },
      { name: "bottom", shape: [10, 30, 10, 20], visible: [10, 30, 10, 10] },
      { name: "outside", shape: [90, 50, 20, 10], visible: [] },
      { name: "outside left", shape: [-30, 10, 20, 10], visible: [] },
      { name: "outside top", shape: [10, -30, 10, 20], visible: [] },
      { name: "right boundary", shape: [80, 10, 20, 10], visible: [] },
      { name: "bottom boundary", shape: [10, 40, 10, 20], visible: [] },
      { name: "cover", shape: [-10, -10, 100, 80], visible: [0, 0, 80, 40] },
      { name: "inside", shape: [10, 10, 20, 10], visible: [10, 10, 20, 10] },
    ]) {
      test(`SVG rectangle clipped at ${name} through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
        const [x, y, width, height] = shape;
        const doc = await render(`<style>body { margin: 0; padding: 0; }</style><svg width="80" height="40"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></svg>`, args, sdk);
        assert.equal(doc.pageCount, 1);
        const paths = doc.getPage(0).evaluateDisplayList().paths;
        if (visible.length === 0) {
          assert.deepEqual(paths, []);
          return;
        }
        assert.equal(paths.length, 1);
        const rect = paths[0]!.segments.find(segment => segment.kind === "rect");
        assert.ok(rect?.kind === "rect");
        const scale = 72 / 96 * (args.includes("--zoom") ? 1.5 : 1);
        near(rect.x, 20 + visible[0]! * scale);
        near(rect.y, 280 - (visible[1]! + visible[3]!) * scale);
        near(rect.width, visible[2]! * scale);
        near(rect.height, visible[3]! * scale);
      });
    }

    for (const size of ['width="0" height="80"', 'width="160" height="0"', 'width="0" height="0"']) {
      test(`zero SVG viewport ${size} is unpainted through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
        const doc = await render(`<svg ${size}><rect x="10" y="10" width="40" height="20"/><text x="24" y="48">SVG</text></svg>`, args, sdk);
        assert.equal(doc.pageCount, 1);
        const display = doc.getPage(0).evaluateDisplayList();
        assert.deepEqual(display.paths, []);
        assert.deepEqual(display.glyphs, []);
        assert.deepEqual(display.images, []);
      });
    }

    test(`omitted SVG viewport dimensions retain defaults through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const content = '<rect x="10" y="10" width="40" height="20"/><text x="24" y="48">SVG</text>';
      const expected = (await render(`<svg width="200" height="100">${content}</svg>`, args, sdk)).getPage(0).evaluateDisplayList();
      for (const size of ["", 'width="200"', 'height="100"']) {
        const doc = await render(`<svg ${size}>${content}</svg>`, args, sdk);
        assert.deepEqual(doc.getPage(0).evaluateDisplayList(), expected);
      }
    });

    test(`SVG text zero and omitted x through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const zoom = args.includes("--zoom") ? 1.5 : 1;
      const positions: number[] = [];
      for (const x of ['x="0"', "", 'x="8"', 'x="16"']) {
        const doc = await render(`<svg width="160" height="80"><text ${x} y="40">X</text></svg>`, args, sdk);
        assert.equal(doc.pageCount, 1);
        const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
        assert.equal(glyphs.length, 1);
        assert.equal(glyphs[0]!.unicode, "X");
        positions.push(glyphs[0]!.matrix[4]);
      }
      // Native wkhtmltopdf 0.12.6: omitted x starts at zero, and each
      // 8 CSS-pixel step moves 6 PDF points (9 points at zoom 1.5).
      near(positions[0]!, 20);
      near(positions[1]!, positions[0]!);
      near(positions[2]! - positions[0]!, 6 * zoom);
      near(positions[3]! - positions[2]!, 6 * zoom);
    });

    test(`SVG text zero and omitted y through ${sdk ? "SDK" : "command"} ${args.join(" ") || "default"}`, async () => {
      const zoom = args.includes("--zoom") ? 1.5 : 1;
      const positions: number[] = [];
      for (const y of ['y="0"', "", 'y="8"', 'y="16"', 'y="32"', 'y="48"']) {
        const doc = await render(`<html><body style="margin:0"><svg width="80" height="40"><text x="24" ${y}>X</text></svg></body></html>`, args, sdk);
        assert.equal(doc.pageCount, 1);
        const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
        assert.equal(glyphs.length, 1);
        assert.equal(glyphs[0]!.unicode, "X");
        positions.push(glyphs[0]!.baselineY);
      }
      // Native wkhtmltopdf 0.12.6, measured by Poppler 24.02.0 -bbox:
      // zero/omitted -> 16 moves down 12pt (18pt at zoom 1.5).
      // PDF baselines decrease downward; compare deltas independently of fonts.
      near(positions[0]! - positions[3]!, 12 * zoom);
      near(positions[1]! - positions[3]!, 12 * zoom);
      near(positions[1]!, positions[0]!);
      near(positions[2]! - positions[3]!, 6 * zoom);
      near(positions[3]! - positions[4]!, 12 * zoom);
      near(positions[4]! - positions[5]!, 12 * zoom);
    });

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

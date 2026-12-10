import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Controls of LibreOffice core cond_format_theme_color3.xlsx at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573: remove the B3:B5 color scale,
// set Letter landscape and D/F/H/J rows 3..5 to -3,0,6; vary only axisPosition.
for (const [fixture, origin, lengths] of [
  ["mixed-sign", 1 / 3, [1 / 3, 0, 2 / 3]],
  ["axis-middle", 0.5, [0.225, 0, 0.45]],
  ["axis-none", 0, [0.1, 0.1 + 0.8 / 3, 0.9]],
] as const) it(`renders ${fixture} geometry and axes with command/async SDK parity`, async () => {
  const input = await readFile(new URL(`./fixtures/data-bars-${fixture}.xlsx`, import.meta.url));
  const files = new Map([["/input.xlsx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!;
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  const bounds = (path: typeof display.paths[number]) => {
    const xs = path.segments.flatMap(segment => "x" in segment ? [segment.x] : []);
    return { left: Math.min(...xs), right: Math.max(...xs), width: Math.max(...xs) - Math.min(...xs) };
  };
  const yellow = display.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0);
  assert.equal(yellow.length, 3, "base cell fills survive");
  const available = bounds(yellow[0]!).width - 0.6;
  const bars = display.paths.filter(path => path.fillColor && !yellow.includes(path));
  assert.equal(bars.length, fixture === "axis-none" ? 12 : 8);
  const strokes = display.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, fixture === "axis-none" ? 0 : 8, "only nonzero bars have axes");
  for (const stroke of strokes) assert.deepEqual([stroke.strokeColor!.r, stroke.strokeColor!.g, stroke.strokeColor!.b], [0, 0, 0]);
  let index = 0;
  for (let row = 0; row < 3; row++) {
    if (!lengths[row]) continue;
    for (let column = 0; column < 4; column++) {
      const bar = bars[index++]!;
      const box = bounds(bar);
      assert.ok(Math.abs(box.width / available - lengths[row]!) < 0.001, `bar width ${box.width}`);
      if (row === 0) assert.deepEqual([bar.fillColor!.r, bar.fillColor!.g, bar.fillColor!.b], [1, 0, 0]);
      if (column === 3) {
        const cellLeft = bounds(yellow[row]!).left + 0.2;
        const barOrigin = row === 0 && fixture !== "axis-none" ? box.right : box.left;
        assert.ok(Math.abs((barOrigin - cellLeft) / available - origin) < 0.001);
        if (fixture !== "axis-none") assert.ok(strokes.some(stroke => Math.abs(bounds(stroke).left - barOrigin) < 0.001));
      }
    }
  }
  assert.equal(display.glyphs.filter(glyph => glyph.unicode === "0").length, 4, "zero values remain visible");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  let stderr = "";
  const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(command.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), output);
  assert.ok(input.equals(await readFuseFile(fs, "/input.xlsx")));
});

it("renders the requested axis color and rejects unsupported modes without replacing output", async () => {
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/data-bars-axis-middle.xlsx", import.meta.url)));
  const sheetPath = "xl/worksheets/sheet1.xml";
  const xml = new TextDecoder().decode(entries.get(sheetPath)!);
  for (const invalid of [false, true]) {
    entries.set(sheetPath, new TextEncoder().encode(invalid
      ? xml.replaceAll('axisPosition="middle"', 'axisPosition="diagonal"')
      : xml.replaceAll('rgb="FF000000"', 'rgb="FF008040"')));
    const previous = new TextEncoder().encode("previous output");
    const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(entries))], ["/input.pdf", previous]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
    if (invalid) {
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /Unsupported XLSX data bar/u);
      assert.deepEqual(files.get("/input.pdf"), previous);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      const strokes = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor);
      assert.equal(strokes.length, 8);
      for (const stroke of strokes) {
        assert.ok(Math.abs(stroke.strokeColor!.g - 128 / 255) < 0.00001);
        assert.ok(Math.abs(stroke.strokeColor!.b - 64 / 255) < 0.00001);
        assert.equal(stroke.strokeColor!.r, 0);
      }
    }
  }
});

import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-pdf-auto-contours.json" with {type: "json"};
import rgbReference from "./fixtures/odt-pdf-rgb-auto-contours.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-auto-contours/inputs.zip", import.meta.url))));

for (const recorded of [reference, rgbReference]) for (const expected of recorded.cases) it(`uses the automatic contour for PDF wrapping and paint (${expected.file})`, async () => {
  const input = inputs.get(expected.file)!;
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const output = await readFuseFile(backing, "/input.pdf"), pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    const rows: {baseline: number; segments: {x: number; text: string}[]}[] = [];
    let previousX = -Infinity;
    for (const glyph of display.glyphs) {
      if (rows.at(-1)?.baseline !== glyph.baselineY) {
        rows.push({baseline: glyph.baselineY, segments: []});
        previousX = -Infinity;
      }
      const segments = rows.at(-1)!.segments;
      // The narrow RGB contour separates runs by less than a full glyph pair.
      if (glyph.matrix[4] - previousX > 15) segments.push({x: glyph.matrix[4], text: ""});
      segments.at(-1)!.text += glyph.unicode;
      previousX = glyph.matrix[4];
    }
    assert.deepEqual(rows.map(row => row.segments.map(segment => segment.text.trim())), expected.rows.map(row => row.segments.map(segment => segment.text)));
    for (const [index, row] of rows.entries()) {
      const recorded = expected.rows[index]!;
      assert.ok(Math.abs(rows[0]!.baseline - row.baseline - recorded.shift) < 0.001, `row ${index} vertical continuation`);
      for (const [i, segment] of row.segments.entries())
        assert.ok(Math.abs(segment.x - rows[0]!.segments[0]!.x - (recorded.segments[i]!.x - 54.1)) < 0.051, `row ${index} segment ${i}: ${segment.x} vs ${recorded.segments[i]!.x}`);
    }
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix.map(value => Math.round(value)), [144, 0, 0, 108, 216, 636]);
    const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
    assert.deepEqual(display.images[0]!.decodedRgba, decodePngImage(media).data, "retain original PNG pixels and alpha");
    const clips = display.images[0]!.clipPaths ?? [];
    if (expected.file.endsWith("disabled-auto.odt")) assert.deepEqual(clips, []);
    else {
      assert.equal(clips.length, 1);
      const clip = clips[0]!;
      const segments = "segments" in clip ? clip.segments : clip;
      const points = segments.filter(segment => segment.kind === "move" || segment.kind === "line");
      if ("outline" in expected && expected.outline) assert.deepEqual(points.map(point => [point.x, point.y]), expected.outline);
      else {
        const bounds = [
          Math.min(...points.map(point => point.x)), 792 - Math.max(...points.map(point => point.y)),
          Math.max(...points.map(point => point.x)), 792 - Math.min(...points.map(point => point.y))
        ];
        for (const [index, value] of bounds.entries())
          assert.ok(Math.abs(value - expected.paintBounds![index]!) < 0.051, "clip to the recorded outline within Writer's 0.05 pt image placement rounding");
      }
    }
    for (const dpi of [72, 144, 288]) {
      const scale = dpi / 72;
      const bitmap = page.renderToBitmap({dpi, hideText: true, cropRect: {x: 216 * scale, y: 48 * scale, width: 144 * scale, height: 108 * scale}});
      if ("outline" in expected && expected.outline?.length === 1)
        assert.ok(bitmap.data.every(value => value === 255), "empty edge contour clips away all picture paint");
      for (const [index, point] of recorded.paintPoints.entries()) {
        const offset = ((point[1]! - 48) * scale * bitmap.width + (point[0]! - 216) * scale) * 4;
        for (let channel = 0; channel < 3; channel++)
          assert.ok(Math.abs(bitmap.data[offset + channel]! - expected.samples[index]![channel]!) <= 1, `paint at ${point}, ${dpi} DPI`);
      }
    }
    if (expected.file.endsWith("alpha-half0-auto-triangle.odt") || expected.file.endsWith("rgb-solid-auto-triangle.odt")) {
      const files = new Map([["/input.odt", input]]);
      const sdk = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
      assert.equal(sdk.exitCode, 0, sdk.stderr);
      assert.deepEqual(files.get("/input.pdf"), output);
      assert.deepEqual(files.get("/input.odt"), input);
    }
  } finally { await backing.destroy(); }
});

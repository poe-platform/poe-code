import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const source = await readFile(new URL("./fixtures/rtf-import-image.rtf", import.meta.url), "utf8");
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.rtf"];

function near(actual: number, expected: number) {
  // Allow three twips for LibreOffice's integer hundredths-mm and PDF rounding.
  assert.ok(Math.abs(actual - expected) < 0.15, `${actual} != ${expected}`);
}

for (const route of ["command", "file", "async", "sync"] as const) {
  async function convert(text: string) {
    const input = new TextEncoder().encode(text), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const files = new Map([["/input.rtf", input]]);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(files.get("/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "command" || route === "file" ? ["input.pdf", "input.rtf"] : ["input.rtf"]);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0);
  }

  // Recorded LibreOffice WASM 24.8.8.0.0 PDFs, converter 2.7.2,
  // core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Frame and image
  // rectangles use top-down page coordinates; image bounds alone miss clipping.
  for (const [name, controls, goals, frame, bounds, baseline] of [
    ["both axes", "\\piccropl120\\piccropt60\\picscalex75\\picscaley150", [1600, 800], [72, 85.802, 127.399, 141.201], [65.85, 79.6, 127.45, 141.2], 152.5],
    ["left X75", "\\piccropl120\\picscalex75", [1600, 800], [72, 85.8, 127.399, 125.8], [65.85, 85.75, 127.45, 125.75], 137.05],
    ["top Y150", "\\piccropt60\\picscaley150", [1600, 800], [72, 85.802, 152, 141.201], [72, 79.6, 152, 141.2], 152.5],
    ["left X150", "\\piccropl120\\picscalex150", [1600, 800], [72, 85.8, 183, 125.8], [59.65, 85.75, 183, 125.75], 137.05],
    ["unchanged X100", "\\piccropl120\\picscaley150", [1600, 800], [72, 85.8, 152, 145.8], [63.1, 85.75, 152, 145.75], 157.05],
    ["negative crop", "\\piccropl-120\\picscalex75", [1600, 800], [72, 85.8, 136.5, 125.8], [77.85, 85.75, 136.5, 125.75], 137.05],
    ["small goal", "\\piccropl120\\piccropt60\\picscalex75\\picscaley150", [640, 240], [72, 85.801, 91.4, 99.201], [69.85, 84.25, 91.45, 99.2], 110.5]
  ] as const) it(`composes RTF crop and scale: ${name} (${route})`, async () => {
    const text = source.replace("\\picwgoal1600\\pichgoal800", `\\picwgoal${goals[0]}\\pichgoal${goals[1]}${controls}`);
    const page = await convert(text), display = page.evaluateDisplayList(), image = display.images[0]!;
    assert.equal(display.images.length, 1);
    assert.ok(image.clipRect);
    const [left, bottom, right, top] = image.clipRect;
    [left, page.height - top, right, page.height - bottom].forEach((value, index) => near(value, frame[index]!));
    const [width, skewY, skewX, height, x, y] = image.matrix;
    assert.equal(skewX, 0); assert.equal(skewY, 0);
    [x, page.height - y - height, x + width, page.height - y].forEach((value, index) => near(value, bounds[index]!));
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    near(page.height - display.glyphs[6]!.baselineY, baseline);
    assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, index) => index % 4 !== 3)).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");

    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const middleX = (bounds[0] + bounds[2]) / 2, middleY = (bounds[1] + bounds[3]) / 2;
    for (let py = 86; py <= Math.floor(frame[3]) + 1; py += 2) for (let px = 69; px <= Math.ceil(frame[2]) + 2; px += 2) {
      const cx = px + 0.5, cy = py + 0.5;
      // Avoid edge antialiasing and the reference's source-unit rounding.
      if ([frame[0], frame[2], bounds[0], bounds[2], middleX].some(edge => Math.abs(cx - edge) < 0.75)
        || [frame[1], frame[3], bounds[1], bounds[3], middleY].some(edge => Math.abs(cy - edge) < 0.75)) continue;
      const visible = cx > Math.max(frame[0], bounds[0]) && cx < Math.min(frame[2], bounds[2]) && cy > Math.max(frame[1], bounds[1]) && cy < Math.min(frame[3], bounds[3]);
      const expected = !visible ? [255, 255, 255] : cy < middleY ? (cx < middleX ? [255, 0, 0] : [0, 255, 0]) : (cx < middleX ? [0, 0, 255] : [255, 255, 0]);
      const offset = (py * raster.width + px) * 4;
      assert.deepEqual([...raster.data.slice(offset, offset + 3)], expected, `visible pixel ${px},${py}`);
    }
  });

  it(`uses the cropped scaled frame for inline text flow (${route})`, async () => {
    const inline = source.replace("Before\\par", "Before ").replace("}\\par After", "} After");
    const controls = "\\piccropl120\\piccropt60";
    const actual = (await convert(inline.replace("\\pichgoal800", "\\pichgoal800" + controls + "\\picscalex75\\picscaley150"))).evaluateDisplayList();
    const expected = (await convert(inline.replace("\\picwgoal1600\\pichgoal800", "\\picwgoal1110\\pichgoal1110" + controls))).evaluateDisplayList();
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Before  After");
    assert.deepEqual(actual.glyphs.map(glyph => glyph.matrix), expected.glyphs.map(glyph => glyph.matrix));
    assert.deepEqual(actual.images[0]!.clipRect, expected.images[0]!.clipRect);
    assert.deepEqual(actual.images[0]!.matrix, expected.images[0]!.matrix);
  });
}

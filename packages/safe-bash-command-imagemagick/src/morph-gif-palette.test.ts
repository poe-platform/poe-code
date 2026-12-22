import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./morph-gif-palette-fixture.json" with { type: "json" };

function pixels(data: Uint8Array): string {
  const normalized = data.slice();
  for (let i = 0; i < normalized.length; i += 4) if (normalized[i + 3] === 0) normalized.fill(0, i, i + 3);
  return Buffer.from(normalized).toString("hex");
}

// Recorded ImageMagick 7.1.2-37/-35 Q16-HDRI patches and displayed canvases.
for (const retained of [false, true]) {
  it.each(fixtures)(`preserves each morphed GIF palette (retained=${retained}): $args`, async fixture => {
    const files = new Map(Object.entries(fixture.files).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
    const result = retained ? await runMagickCli(fixture.args, { filesystem, cwd: "/" }) : await runConvertCli(fixture.args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    const displayed = decodeImage(output, { animated: true });
    expect(displayed.pages).toBe(fixture.expected.length);
    for (const [page, expected] of fixture.expected.entries()) {
      const patch = decodeImage(output, { page, coalesce: false });
      expect(patch).toMatchObject({ width: expected.w, height: expected.h, virtualCanvas: { x: expected.x, y: expected.y, width: expected.pw, height: expected.ph } });
      expect(displayed.delay?.[page]).toBe(expected.delay * 10);
      expect(patch.disposal).toBe(expected.dispose);
      expect(pixels(patch.data)).toBe(expected.patch);
      expect(pixels(displayed.data.subarray(page * expected.pw * expected.ph * 4, (page + 1) * expected.pw * expected.ph * 4))).toBe(expected.visible);
    }
  });
}

it.each([0, 1])("keeps exact shared palettes for morph count %i", async count => {
  const fixture = fixtures[0]!;
  const files = new Map(Object.entries(fixture.files).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
  const args = [...fixture.args];
  args[args.indexOf("-morph") + 1] = String(count);
  expect(await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
  const decoded = decodeImage(files.get("/out.raw")!, { animated: true });
  const expected = Uint8Array.from(Array.from({ length: count + 2 }, (_, frame) =>
    Array.from({ length: 80 }, (_, i) => [25 * (i % 10), 30 + 120 * frame / (count + 1), 30 * Math.floor(i / 10), 255]).flat()).flat());
  expect(pixels(decoded.data)).toBe(pixels(expected));
});

import { expect, it, onTestFinished } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";

import { runMagickCli, runMagickCliSync } from "./index.js";

  it.each([
    ["red", [255, 0, 0]],
    ["lime", [0, 255, 0]],
    ["white", [255, 255, 255]],
    ["black", [0, 0, 0]],
    ["#123456", [18, 52, 86]],
  ] as const)(`uses the solid %s color for the GIF canvas (sync)`, async (color, rgb) => {
    for (const exposed of [true, false]) {
      const files = new Map<string, Uint8Array>();

      const args = ["-size", "2x1", `xc:${color}`, "-repage", exposed ? "3x1+1+0" : "2x1+0+0", "gif:-"];

      let output: Uint8Array;
      {
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        output = result.stdoutBytes!;
      }
      const background = output[11]!;
      expect(Array.from(output.slice(13 + background * 3, 16 + background * 3))).toEqual(rgb);
      const image = decodeImage(output, { coalesce: false });
      expect(image).toMatchObject({ width: 2, height: 1, virtualCanvas: { width: exposed ? 3 : 2, height: 1, x: exposed ? 1 : 0, y: 0 } });
      expect(Array.from(image.data)).toEqual([...rgb, 255, ...rgb, 255]);
    }
  });

// ImageMagick 7.1.2: a new solid first frame owns the screen background,
// even when an explicit background is absent from that frame's palette.
for (const retained of [false, true]) {
  it.each([undefined, "red", "black"])(`uses the first solid animation color (retained=${retained}, background=%s)`, async background => {
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = await runMagickCli([
      "(", "-size", "2x2", "-delay", "1x24", "xc:red", ")",
      "(", "-size", "2x2", "-delay", "7x1000", "xc:red", ")",
      "(", "-size", "2x2", "-delay", "1x3", "xc:blue", ")",
      ...(background ? ["-background", background] : []),
      "-loop", "4", "-write", "/copy.gif", "/out.gif"
    ], retained ? { filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    for (const path of ["/copy.gif", "/out.gif"]) {
      const bytes = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
      const offset = 13 + bytes[11]! * 3;
      expect([...bytes.subarray(offset, offset + 3)]).toEqual([255, 0, 0]);
      const decoded = decodeImage(bytes, { animated: true });
      expect(decoded).toMatchObject({ width: 2, height: 6, pageHeight: 2, delay: [40, 0, 330], loop: 4 });
      expect([...decoded.data]).toEqual([[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255]].flatMap(pixel => Array.from({ length: 4 }, () => pixel).flat()));
    }
  });
}

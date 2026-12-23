import { describe, expect, it } from "vitest";
import { encodeImage, readImageMetadata, type RgbaImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";

const image: RgbaImage = {
  width: 2, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255),
  format: "png", depth: "uchar", space: "srgb", density: 72, hasAlpha: false,
  properties: { Description: "Keep this description", Software: "Image editor" }
};

function chunks(bytes: Uint8Array) {
  const result: { type: string; bytes: Uint8Array }[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let position = 8; position < bytes.length;) {
    const end = position + 12 + view.getUint32(position);
    result.push({ type: new TextDecoder().decode(bytes.subarray(position + 4, position + 8)), bytes: bytes.slice(position, end) });
    position = end;
  }
  return result;
}

describe.each(["buffered", "retained"] as const)("PNG physical DPI edits (%s)", route => {
  it.each([
    { args: ["-s", "dpiWidth", "96.5"], axis: "x", dpi: 96.5 },
    { args: ["-s", "dpiHeight", "150.5"], axis: "y", dpi: 150.5 },
    { args: ["-d", "dpiWidth"], axis: "x", dpi: 72 },
    { args: ["-d", "dpiHeight"], axis: "y", dpi: 72 }
  ] as const)("uses physical units or defaults for $args", async ({ args, axis, dpi }) => {
    const defaults: Uint8Array[] = [];
    for (const resolution of [
      undefined,
      { x: 3, y: 7, unit: "unknown" },
      { x: 30, y: 70, unit: "unknown" },
      { x: 10000, y: 5000, unit: "meter" }
    ] as const) {
      const input = encodeImage({ ...image, ...(resolution ? { resolution } : {}) }, { format: "png" }).data;
      expect(readImageMetadata(input).resolution).toEqual(resolution);
      const original = input.slice(), files = new Map([["/photo.png", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/photo.png", input);
      const source = route === "buffered" ? files : { filesystem: fs, cwd: "/" };
      expect(await runSipsCli([...args, "/photo.png"], source)).toMatchObject({ exitCode: 0, stderr: "" });
      const output = route === "buffered" ? files.get("/photo.png")! : await readFuseFile(fs, "/photo.png");
      const x = axis === "x" ? dpi : resolution?.unit === "meter" ? 254 : 72;
      const y = axis === "y" ? dpi : resolution?.unit === "meter" ? 127 : 72;
      const metadata = readImageMetadata(output);
      expect(metadata.resolution).toEqual({ x: Math.round(x / 0.0254), y: Math.round(y / 0.0254), unit: "meter" });
      // Check TIFF rational axes and ResolutionUnit independently of PNG pHYs.
      const exif = metadata.exif!, view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength);
      const little = exif[0] === 73, start = view.getUint32(4, little), values = new Map<number, number>();
      for (let index = 0; index < view.getUint16(start, little); index++) {
        const entry = start + 2 + index * 12, tag = view.getUint16(entry, little);
        if (tag === 296) values.set(tag, view.getUint16(entry + 8, little));
        if (tag === 282 || tag === 283) {
          const offset = view.getUint32(entry + 8, little);
          values.set(tag, view.getUint32(offset, little) / view.getUint32(offset + 4, little));
        }
      }
      expect(values).toEqual(new Map([[282, x], [283, y], [296, 2]]));
      const unchanged = (chunk: { type: string }) => chunk.type !== "pHYs" && chunk.type !== "eXIf";
      expect(chunks(output).filter(unchanged)).toEqual(chunks(original).filter(unchanged));
      expect(input).toEqual(original);
      if (resolution?.unit !== "meter") defaults.push(output);
    }
    expect(defaults[1]).toEqual(defaults[0]);
    expect(defaults[2]).toEqual(defaults[0]);
  });
});

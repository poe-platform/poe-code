import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { readImageMetadata, decodeImage } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow Tests/images/photoshop-200dpi.jpg, revision 9990410f002fe8e8667511e53f7454d71cb8fbda.
// Native ImageMagick: 200x200 DPI, or 200x100 after editing only ResolutionInfo's Y value.
const original = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/photoshop-200dpi.jpg", import.meta.url)));
function input(exif: boolean, photoshop: boolean, y: number, sourceX = 200) {
  const parts = [original.slice(0, 2)];
  let at = 2;
  while (original[at + 1] !== 218) {
    const end = at + 2 + (original[at + 2]! << 8 | original[at + 3]!);
    const marker = original[at + 1], segment = original.slice(at, end);
    if (marker === 237) {
      const view = new DataView(segment.buffer);
      for (let offset = 18; offset < segment.length;) {
        const nameSize = segment[offset + 6]! + 1;
        const sizeAt = offset + 6 + nameSize + nameSize % 2;
        const length = view.getUint32(sizeAt);
        if (view.getUint16(offset + 4) === 0x03ed) {
          view.setUint32(sizeAt + 4, sourceX * 65536);
          view.setUint32(sizeAt + 12, y * 65536);
        }
        offset = sizeAt + 4 + length + length % 2;
      }
    }
    if ((exif || marker !== 225 || segment[4] !== 69) && (photoshop || marker !== 237)) parts.push(segment);
    at = end;
  }
  return new Uint8Array([...parts.flatMap(part => [...part]), ...original.subarray(at)]);
}

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it.each([
    { exif: false, photoshop: true, y: 200, x: 200, effectiveY: 200 },
    { exif: false, photoshop: true, sourceX: 0, y: 200, x: 72, effectiveY: 200 },
    { exif: false, photoshop: true, y: 0, x: 200, effectiveY: 72 },
    { exif: false, photoshop: true, sourceX: 0, y: 0, x: 72, effectiveY: 72 },
    { exif: false, photoshop: true, y: 100, x: 200, effectiveY: 100 },
    { exif: true, photoshop: true, y: 100, x: 200, effectiveY: 200 },
    { exif: true, photoshop: false, y: 200, x: 200, effectiveY: 200 },
    { exif: false, photoshop: false, y: 200, x: 72, effectiveY: 72 }
  ])(`uses JPEG Photoshop fallback throughout conversions (${mode}): $exif/$photoshop/$y`, async ({ exif, photoshop, y, x, effectiveY, sourceX }) => {
    expect(createHash("sha256").update(original).digest("hex")).toBe("c38c9409aab491aa24eeacaeecd9a3cf9b3603f0f2a55383342a60118f02ecb3");
    const source = input(exif, photoshop, y, sourceX), before = source.slice();
    const metadata = readImageMetadata(source);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/in.jpg", source]]);
    await writeFuseFile(fs, "/in.jpg", source);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      let stdout = "", stderr = "";
      const result = await createMagickCommand().execute({ command: "magick", args, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      return { ...result, stdout, stderr };
    };
    const read = async (path: string) => mode === "retained" || mode === "command" ? readFuseFile(fs, path) : files.get(path)!;
    expect(await run(["/in.jpg", "-format", "%w|%h|%x|%y|%U", "info:"])).toEqual({ exitCode: 0, stderr: "", stdout: `200|200|${x}|${effectiveY}|${!exif && !photoshop ? "Undefined" : "PixelsPerInch"}` });
    for (const override of [false, true]) {
      expect(await run([...(override ? ["-density", "100x50"] : []), "/in.jpg", "/out.pdf"])).toMatchObject({ exitCode: 0, stderr: "" });
      const pdf = new TextDecoder().decode(await read("/out.pdf"));
      const box = pdf.slice(pdf.lastIndexOf("/MediaBox")).split("[")[1]!.split("]")[0]!.trim().split(" ").filter(Boolean).map(Number);
      expect(box).toEqual([0, 0, 14400 / (override ? 100 : sourceX === 0 || y === 0 ? 72 : x), 14400 / (override ? 50 : sourceX === 0 || y === 0 ? 72 : effectiveY)]);
    }
    expect(await run(["/in.jpg", "-units", "PixelsPerInch", "-resample", "100", "PNG24:/resampled.png"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(readImageMetadata(await read("/resampled.png"))).toMatchObject({ width: Math.round(20000 / x), height: Math.round(20000 / effectiveY) });
    for (const format of ["png", "jpg"]) {
      expect(await run(["/in.jpg", `/out.${format}`])).toMatchObject({ exitCode: 0, stderr: "" });
      const bytes = await read(`/out.${format}`), output = readImageMetadata(bytes);
      expect(output.density, format).toBeCloseTo(format === "png" && (sourceX === 0 || y === 0) ? 72 : sourceX === 0 ? 0 : x, 0);
      expect(output.xmp).toEqual(metadata.xmp);
      if (photoshop && !exif) expect(output.photoshop).toEqual(metadata.photoshop);
      if (format === "png") expect(decodeImage(bytes).data).toEqual(decodeImage(source).data);
    }
    expect(source).toEqual(before);
    expect(await read("/in.jpg")).toEqual(before);
  });
}

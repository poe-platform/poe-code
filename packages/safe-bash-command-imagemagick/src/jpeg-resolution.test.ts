import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage, readImageMetadata } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli, runIdentifyCli } from "./index.js";

const raster = {
  width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255),
  format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
} as const;

for (const mode of ["buffered", "retained", "command"]) {
  for (const tagged of [false, true]) {
    for (const override of [false, true]) {
      it(`preserves JPEG resolution provenance (${mode}, tagged=${tagged}, override=${override})`, async () => {
        const input = encodeImage({ ...raster, ...(tagged ? { resolution: { x: 4000, y: 2000, unit: "meter" as const } } : {}) }, { format: "png" }).data;
        expect(readImageMetadata(input).resolution).toEqual(tagged ? { x: 4000, y: 2000, unit: "meter" } : undefined);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/input.png", input]]);
        await writeFuseFile(fs, "/input.png", input);
        const args = ["/input.png", ...(override ? ["-units", "PixelsPerInch", "-density", "144x72"] : []), "/output.jpg"];
        const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
          args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} } })
          : await runConvertCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0 });
        const output = mode === "buffered" ? files.get("/output.jpg")! : await readFuseFile(fs, "/output.jpg");
        expect(Array.from(output.subarray(0, 11))).toEqual([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0]);
        expect(Array.from(output.subarray(13, 18))).toEqual(override ? [1, 0, 144, 0, 72] : tagged ? [2, 0, 40, 0, 20] : [0, 0, 1, 0, 1]);
      });
    }
  }
}

it("honors an explicit JPEG encoder density without source resolution", () => {
  const { data } = encodeImage(raster, { format: "jpeg", density: 144 });
  expect(Array.from(data.subarray(13, 18))).toEqual([1, 0, 144, 0, 144]);
});

// Native ImageMagick ignores these JFIF aspect ratios when units are undefined.
for (const mode of ["buffered", "retained"] as const) {
  it.each([
    [0, 1, 1, "72|72|Undefined"],
    [0, 3, 2, "72|72|Undefined"],
    [0, 4, 3, "72|72|Undefined"],
    [0, 16, 9, "72|72|Undefined"],
    [0, 16, 10, "72|72|Undefined"],
    [0, 150, 75, "150|75|Undefined"],
    [1, 1, 1, "1|1|PixelsPerInch"],
    [1, 150, 75, "150|75|PixelsPerInch"],
    [2, 60, 30, "60|30|PixelsPerCentimeter"],
  ])(`reads JFIF resolution (${mode}, units=%i, %ix%i)`, async (units, x, y, expected) => {
    const input = encodeImage(raster, { format: "jpeg" }).data;
    input.set([units, 0, x, 0, y], 13);
    const files = new Map([["/input.jpg", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", input);
    const source = mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" };
    expect(await runIdentifyCli(["-format", "%x|%y|%U", "/input.jpg"], source))
      .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    expect(await runConvertCli(["/input.jpg", "-format", "%x|%y|%U", "info:"], source))
      .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });

  it(`retains EXIF resolution alongside a JFIF aspect ratio (${mode})`, async () => {
    const input = encodeImage({ ...raster, orientation: 6, resolution: { x: 150, y: 75, unit: "inch" } }, { format: "jpeg" }).data;
    input.set([0, 0, 1, 0, 1], 13);
    const files = new Map([["/input.jpg", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", input);
    const source = mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" };
    expect(await runIdentifyCli(["-format", "%x|%y|%U", "/input.jpg"], source))
      .toEqual({ exitCode: 0, stdout: "150|75|PixelsPerInch", stderr: "" });
    expect(await runConvertCli(["/input.jpg", "-format", "%x|%y|%U", "info:"], source))
      .toEqual({ exitCode: 0, stdout: "150|75|PixelsPerInch", stderr: "" });
  });

  it.each(["png", "tiff"] as const)(`does not write JPEG aspect ratio as %s resolution (${mode})`, async format => {
    const input = encodeImage(raster, { format: "jpeg" }).data;
    expect(Array.from(input.subarray(13, 18))).toEqual([0, 0, 1, 0, 1]);
    const files = new Map([["/input.jpg", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", input);
    const source = mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" };
    expect(await runConvertCli(["/input.jpg", `/output.${format}`], source))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = mode === "buffered" ? files.get(`/output.${format}`)! : await readFuseFile(filesystem, `/output.${format}`);
    expect(readImageMetadata(output).resolution).toBeUndefined();
    expect(await runIdentifyCli(["-format", "%x|%y|%U", `/output.${format}`], source))
      .toEqual({ exitCode: 0, stdout: `72|72|${format === "tiff" ? "PixelsPerInch" : "Undefined"}`, stderr: "" });
  });
}

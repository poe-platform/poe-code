import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage, readImageMetadata, buildExifApp1Segment } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained", "command"] as const) {
  it.each([
    ["exif-first", 144, 72],
    ["jfif-first", 144, 72],
    ["exif-first", 300, 72],
    ["no-exif", 144, 144],
    ["no-jfif", 144, 72],
  ] as const)(`uses EXIF resolution before JFIF (${mode}, %s, %i)`, async (order, jfifDensity, expectedDensity) => {
    const jpeg = encodeImage({ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(255),
      format: "jpeg", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "jpeg" }).data;
    const jfif = jpeg.slice(2, 20);
    jfif.set([1, jfifDensity >>> 8, jfifDensity & 255, jfifDensity >>> 8, jfifDensity & 255], 11);
    const profile = buildExifApp1Segment({ resolution: { x: 72, y: 72, unit: "inch" } });
    const exif = Uint8Array.from([255, 225, (profile.length + 2) >>> 8, (profile.length + 2) & 255, ...profile]);
    const markers = order === "no-exif" ? [jfif] : order === "no-jfif" ? [exif]
      : order === "exif-first" ? [exif, jfif] : [jfif, exif];
    const input = Uint8Array.from([255, 216, ...markers.flatMap(marker => Array.from(marker)), ...jpeg.subarray(20)]);
    const files = new Map([["/input.jpg", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.jpg", input);
    const run = async (command: "identify" | "magick", args: string[]) => {
      if (mode === "command") {
        let stdout = "", stderr = "";
        const result = await (command === "identify" ? createIdentifyCommand() : createMagickCommand()).execute({
          command, args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async chunk => { stdout += new TextDecoder().decode(chunk); } }, stderr: { write: async chunk => { stderr += new TextDecoder().decode(chunk); } },
        });
        return { ...result, stdout, stderr };
      }
      if (mode === "sync") return command === "identify" ? runIdentifyCliSync(args, files) : runMagickCliSync(args, files);
      const source = mode === "buffered" ? files : { filesystem: fs, cwd: "/" };
      return command === "identify" ? runIdentifyCli(args, source) : runMagickCli(args, source);
    };
    expect(await run("identify", ["-format", "%x|%y|%U", "/input.jpg"]))
      .toMatchObject({ exitCode: 0, stdout: `${expectedDensity}|${expectedDensity}|PixelsPerInch`, stderr: "" });
    for (const output of ["/resampled.png", "/rewrite.jpg", "/override.png"]) {
      const options = output === "/resampled.png" ? ["-resample", "144"]
        : output === "/override.png" ? ["-density", "144", "-resample", "144"] : [];
      expect(await run("magick", ["/input.jpg", ...options, output])).toMatchObject({ exitCode: 0, stderr: "" });
      const metadata = readImageMetadata(mode === "buffered" || mode === "sync" ? files.get(output)! : await readFuseFile(fs, output));
      const size = output === "/resampled.png" ? 8 * 144 / expectedDensity : 8;
      expect([metadata.width, metadata.height]).toEqual([size, size]);
      if (output === "/rewrite.jpg") expect(metadata.resolution).toEqual({ x: expectedDensity, y: expectedDensity, unit: "inch" });
    }
  });
}

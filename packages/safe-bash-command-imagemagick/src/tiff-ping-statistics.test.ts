import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

const valid = encodeImage({ width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]),
  density: 72, channels: 3, hasAlpha: false, space: "srgb", format: "raw", depth: "uchar", bitsPerSample: 8 }, { format: "tiff" }).data;
const invalid = valid.slice();
const view = new DataView(invalid.buffer, invalid.byteOffset, invalid.byteLength);
const little = invalid[0] === 73, directory = view.getUint32(4, little);
// Keep the TIFF header readable but declare a strip too short to contain the pixels.
for (let entry = directory + 2; entry < directory + 2 + view.getUint16(directory, little) * 12; entry += 12) {
  if (view.getUint16(entry, little) === 279) view.setUint32(entry + 8, 1, little);
}

for (const mode of ["magick", "identify", "sync", "buffered", "retained"] as const) {
  for (const good of [false, true]) {
    for (const full of [false, true]) {
      it(`keeps TIFF ping statistics metadata-only (${mode}, valid=${good}, full=${full})`, async () => {
        const bytes = good ? valid : invalid, files = new Map([["/input.tif", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.tif", bytes);
        const args = ["-ping", ...(full ? ["+ping"] : []), "-format",
          "%w|%h|%z|%[colorspace]|%[min]|%[max]|%[mean]|%k|%[entropy]|%[standard-deviation]|%[opaque]|%[type]", "/input.tif"];
        let stdout = "", stderr = "";
        const argumentValues = createCommandArguments(mode === "magick" ? ["identify", ...args] : args);
        const result = mode === "magick" || mode === "identify" ? { ...await (mode === "magick" ? createMagickCommand() : createIdentifyCommand()).execute({
          command: mode, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }), stdout, stderr } : mode === "sync" ? runIdentifyCliSync(args, files)
          : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        if (full && !good) {
          expect(result.exitCode).toBe(1);
          expect(result.stderr).toContain("TIFF");
          expect(result.stdout).toBe("");
        } else {
          expect(result.exitCode, result.stderr).toBe(0);
          expect(result.stderr).toBe("");
          if (full) expect(result.stdout).toMatch(/^2\|1\|8\|sRGB\|0\|65535\|21845\|2\|/);
          else expect(result.stdout).toBe("2|1|8|sRGB|1.79769e+308|-1.79769e+308|0|0|0|0|True|TrueColor");
        }
      });
    }
  }
}

for (const mode of ["sync", "retained"] as const) {
  it.each([
    { options: ["xc:gray50", "-colorspace", "gray"], expected: "1|0|0|True|Grayscale|1" },
    { options: ["xc:red", "-colorspace", "CMYK"], expected: "1|0|0|True|ColorSeparation|1" },
    { options: ["xc:#ff000080"], expected: "0|1.79769e+308|-1.79769e+308|True|TrueColor|1" }
  ])(`matches native TIFF ping header types (${mode}, $options)`, async ({ options, expected }) => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-size", "2x2", ...options, "/input.tif"], files).exitCode).toBe(0);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.tif", files.get("/input.tif")!);
    const args = ["-ping", "-format", "%k|%[min]|%[max]|%[opaque]|%[type]|%[bit-depth]", "/input.tif"];
    const result = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, { filesystem:filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: expected });
  });
}

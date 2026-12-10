import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { encodeImage } from "@poe-code/image-ast/portable";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const inputs = [false, true].map(hasAlpha => encodeImage({
  width: 24, height: 16,
  data: Uint8Array.from({ length: 24 * 16 * 4 }, (_, i) => i % 4 === 3 ? hasAlpha ? Math.floor(i / 4) % 256 : 255 : (i * 67 + Math.floor(i / 96) * 19) % 256),
  format: "png", channels: hasAlpha ? 4 : 3, hasAlpha, space: "srgb", depth: "uchar", bitsPerSample: 8, density: 72,
}, { format: "png" }).data);
const [rgb, rgba] = inputs as [Uint8Array, Uint8Array];
for (const mode of ["buffered", "sync", "retained", "command"] as const)
for (const [source, options] of [
  [rgb, ["-alpha", "copy"]],
  [rgba, ["-background", "white", "-alpha", "remove"]],
  [rgb, ["-colorspace", "HSL", "-colorspace", "sRGB"]],
  [rgb, ["-despeckle"]],
  [rgba, ["-grayscale", "Average"]],
  [rgba, ["-type", "GrayscaleAlpha"]],
  [rgb, ["-alpha", "shape"]],
  [rgb, ["-statistic", "StandardDeviation", "3x3"]],
  [rgb, ["-bias", "50%", "-convolve", "0,1,0,1,-4,1,0,1,0"]],
  [rgb, ["(", "-size", "1x256", "gradient:red-blue", ")", "-clut"]],
  [rgb, ["-poly", "1,1"]],
  [rgb, ["-alpha", "copy", "-depth", "8"]],
  [rgb, ["-negate"]],
] as const)
it(`${mode}: ${options.join(" ")}`, async () => {
  const files = new Map<string, Uint8Array>([["/in.png", source]]);
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", source);
  const args = ["/in.png", ...options, "/out.png"];
  const errors: Uint8Array[] = [];
  const argumentValues = createCommandArguments(args);
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
  expect(result.exitCode).toBe(0);
  expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe("");
  const bytes = mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
  expect(bytes[24]).toBe(8);
});

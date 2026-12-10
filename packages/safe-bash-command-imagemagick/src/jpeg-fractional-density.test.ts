import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const icc = new Uint8Array(readFileSync(new URL("./fixtures/icc/srgb.icc", import.meta.url)));
const xmp = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"><test>density</test></x:xmpmeta>');

// Native ImageMagick truncates each JFIF axis after converting meters to centimeters.
it.each([
  { name: "inherited", tagged: true, options: [], expected: [2, 56, 71] },
  { name: "centimeters", tagged: true, options: ["-units", "PixelsPerCentimeter", "-density", "56.69x71.99"], expected: [2, 56, 71] },
  { name: "inches", tagged: true, options: ["-units", "PixelsPerInch", "-density", "143.99x90.75"], expected: [1, 143, 90] },
  { name: "integer", tagged: true, options: ["-units", "PixelsPerCentimeter", "-density", "57"], expected: [2, 57, 57] },
  { name: "untagged", tagged: false, options: [], expected: [0, 1, 1] },
  { name: "PNG control", tagged: true, options: ["-units", "PixelsPerInch", "-density", "300"], expected: undefined },
])("preserves JPEG metadata and pixels: $name", async ({ tagged, options, expected }) => {
  const input = encodeImage({ width: 8, height: 5,
    data: Uint8Array.from({ length: 160 }, (_, i) => i % 4 === 3 ? 255 : (i * 13) % 256),
    format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
    icc, xmp, ...(tagged ? { resolution: { x: 5669, y: 7199, unit: "meter" as const } } : {})
  }, { format: "png" }).data;
  const original = input.slice();
  const outputPath = expected ? "/out.jpg" : "/out.png";
  const args = ["/in.png", ...options, "-quality", "90", outputPath];
  const control = new Map([["/in.png", input]]);
  expect(runMagickCliSync(["/in.png", "-quality", "90", outputPath], control).exitCode).toBe(0);
  const pixels = decodeImage(control.get(outputPath)!).data;
  let reference: Uint8Array | undefined;
  for (const mode of ["buffered", "sync", "retained", "command"] as const) {
    const files = new Map([["/in.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }) : mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    if ("stderr" in result && typeof result.stderr === "string") stderr = result.stderr;
    expect(result.exitCode, `${mode}: ${stderr}`).toBe(0);
    expect(stderr).toBe("");
    const output = mode === "buffered" || mode === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    if (expected && reference) expect(output).toEqual(reference);
    reference = output;
    if (expected) {
      expect(Array.from(output.subarray(6, 11))).toEqual([74, 70, 73, 70, 0]);
      expect([output[13], output[14]! * 256 + output[15]!, output[16]! * 256 + output[17]!]).toEqual(expected);
    } else {
      expect(readImageMetadata(output).resolution).toEqual({ x: 11811, y: 11811, unit: "meter" });
    }
    const decoded = decodeImage(output);
    expect(decoded.data).toEqual(pixels);
    expect(decoded.icc).toEqual(icc);
    expect(decoded.xmp).toEqual(xmp);
    expect(input).toEqual(original);
  }
});

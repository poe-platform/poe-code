import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodePngImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const depth of [8, 16] as const)
it(`${mode}: lossless WebP rounds every ${depth}-bit sample`, async () => {
  const data16 = Uint16Array.from({ length: 256 * 256 * 4 }, (_, i) => i % 4 === 3 ? 65535 : Math.floor(i / 4));
  const data = Uint8Array.from(data16, value => value >>> 8);
  const input = encodePngImage({ width: 256, height: 256, format: "png", space: "b-w", channels: 1, hasAlpha: false, depth: depth === 16 ? "ushort" : "uchar", density: 72, data, ...(depth === 16 ? { data16 } : {}) }, { pngBitDepth: depth, pngColorType: 0 });
  const expected = depth === 16 ? Uint8Array.from(data16, value => Math.round(value / 257)) : data;
  const files = new Map([["/input.png", input]]), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", input);
  const argv = ["/input.png", "-define", "webp:lossless=true", "/output.webp"];
  const argumentValues = createCommandArguments(argv);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect("stderr" in result ? result.stderr : stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/output.webp") : files.get("/output.webp")!;
  const decoded = decodeImage(output);
  expect([decoded.width, decoded.height]).toEqual([256, 256]);
  expect(Buffer.from(decoded.data).equals(Buffer.from(expected))).toBe(true);
});

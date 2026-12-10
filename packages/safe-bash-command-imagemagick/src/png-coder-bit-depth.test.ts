import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick Q16: PNG24 rounds before storing even at explicit depth 16.
for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const write of [false, true])
for (const coder of ["PNG24", "PNG32", "PNG48", "PNG64"])
for (const depth of [undefined, 8, 16])
for (const color of coder === "PNG24" ? [undefined, 2] : [undefined])
it(`${mode}: ${coder} depth=${depth}, color=${color}, write=${write}`, async () => {
  const data16 = Uint16Array.of(3545, 63579, 170, 65535);
  const input = encodePngImage({ width: 1, height: 1, data: Uint8Array.from(data16, value => value >>> 8), data16, bitsPerSample: 16, format: "png", space: "srgb", channels: 3, depth: "ushort", density: 72, hasAlpha: false });
  const original = input.slice();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const files = new Map([["/input.png", input]]);
  await writeFuseFile(fs, "/input.png", input);
  const output = `${coder}:/out.png`;
  const argv = ["/input.png", ...(color === undefined ? [] : ["-define", `png:color-type=${color}`]), ...(depth === undefined ? [] : ["-define", `png:bit-depth=${depth}`]), ...(write ? ["-write", output, "null:"] : [output])];
  const argumentValues = createCommandArguments(argv);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect(result.exitCode).toBe(0);
  expect("stderr" in result ? result.stderr : stderr).toBe("");
  const bytes = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
  const expectedDepth = depth ?? (coder === "PNG48" || coder === "PNG64" ? 16 : 8);
  expect(Array.from(bytes.slice(24, 26))).toEqual([expectedDepth, coder === "PNG32" || coder === "PNG64" ? 6 : 2]);
  const decoded = decodePngImage(bytes);
  expect(decoded.data16 ?? Uint16Array.from(decoded.data, value => value * 257)).toEqual(
    expectedDepth === 8 || coder === "PNG24" ? Uint16Array.of(3598, 63479, 257, 65535) : data16);
  expect(input).toEqual(original);
  expect(await readFuseFile(fs, "/input.png")).toEqual(original);
});

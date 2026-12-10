import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const gray of [true, false])
for (const writes of [1, 2])
for (const depth of [1, 2, 4, 8, 16])
for (const regard of [false, true])
it(`${mode}: writes grayscale-alpha depth ${depth}, gray=${gray}, writes=${writes}, regard=${regard}`, async () => {
  const data16 = Uint16Array.of(3545, gray ? 3545 : 63579, 3545, 30000, 63579, 63579, 63579, 170);
  const data = Uint8Array.from(data16, value => Math.round(value / 257));
  const input = encodePngImage({ width: 2, height: 1, data, data16, bitsPerSample: 16,
    format: "png", space: gray ? "b-w" : "srgb", channels: gray ? 2 : 4, depth: "ushort", density: 72, hasAlpha: true });
  const sentinel = Buffer.from("QA destination sentinel");
  const files = new Map([["/input.png", input], ["/output.png", sentinel]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", input);
  await writeFuseFile(fs, "/output.png", sentinel);
  const argv = ["/input.png", ...(regard ? ["-regard-warnings"] : []),
    "-define", "png:color-type=4", "-define", `png:bit-depth=${depth}`, ...(writes === 2 ? ["-write", "/intermediate.png"] : []), "/output.png"];
  const argumentValues = createCommandArguments(argv);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect(result.exitCode).toBe((depth < 8 || !gray) && regard ? 1 : 0);
  expect("stderr" in result ? result.stderr : stderr).toBe(depth < 8 || !gray ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n".repeat(writes) : "");
  const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/output.png") : files.get("/output.png")!;
  expect(Array.from(output.slice(24, 26))).toEqual([Math.max(8, depth), gray ? 4 : 6]);
  const decoded = decodePngImage(output);
  expect(depth === 16 ? decoded.data16 : decoded.data).toEqual(depth === 16 ? data16 : data);
  expect(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")).toEqual(input);
});

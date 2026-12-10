import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const depth of [1, 2, 4])
for (const kind of ["gray8", "gray16", "rgb16", "alpha16", "exact"])
it(`${mode}: preserves ${kind} with PNG depth ${depth}`, async () => {
  const high = kind.endsWith("16"), alpha = kind === "alpha16", gray = kind !== "rgb16";
  const data16 = Uint16Array.of(3545, gray ? 3545 : 63579, gray ? 3545 : 170, alpha ? 30000 : 65535);
  const data = kind === "exact" ? Uint8Array.of(255, 255, 255, 255) : Uint8Array.from(data16, value => Math.round(value / 257));
  const input = encodePngImage({ width: 1, height: 1, data, ...(high ? { data16 } : {}), bitsPerSample: high ? 16 : 8, format: "png", space: gray ? "b-w" : "srgb", channels: alpha ? 2 : gray ? 1 : 3, depth: high ? "ushort" : "uchar", density: 72, hasAlpha: alpha });
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const files = new Map([["/input.png", input]]);
  await writeFuseFile(fs, "/input.png", input);
  const argv = ["/input.png", "-define", `png:bit-depth=${depth}`, "png:-"];
  const argumentValues = createCommandArguments(argv);
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect(result.exitCode).toBe(0);
  expect("stderr" in result ? result.stderr : stderr).toBe(kind === "exact" || kind === "gray16" ? "" : "magick: Cannot write image with defined png:bit-depth or png:color-type\n");
  const output = mode === "command" ? Buffer.concat(stdout) : "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
  expect(output[24]).toBe(kind === "exact" || kind === "gray16" ? depth : high ? 16 : 8);
  const decoded = decodePngImage(output);
  expect(kind === "gray16" ? decoded.data : high ? decoded.data16 : decoded.data).toEqual(kind === "gray16" ? Uint8Array.from(data, (value, i) => i % 4 === 3 ? 255 : Math.round(value * (2 ** depth - 1) / 255) * 255 / (2 ** depth - 1)) : high ? data16 : data);
  expect(await readFuseFile(fs, "/input.png")).toEqual(input);
});

import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const output of [["PNG24:-"], ["PNG32:-"], ["-define", "png:bit-depth=8", "-define", "png:color-type=2", "png:-"], ["PNG48:-"], ["-define", "png:color-type=3", "png:-"]])
it(`${mode}: quantizes ${output.join(" ")}`, async () => {
  const data16 = Uint16Array.of(3545, 63579, 170, 65535);
  const input = encodePngImage({ width: 1, height: 1, data: Uint8Array.from(data16, value => value >>> 8), data16, bitsPerSample: 16, format: "png", space: "srgb", channels: 3, depth: "ushort", density: 72, hasAlpha: false });
  const original = input.slice();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const files = new Map([["/input.png", input]]);
  await writeFuseFile(fs, "/input.png", input);
  const run = async (depth: boolean) => {
    const argv = ["/input.png", ...(depth ? ["-depth", "8"] : []), ...output];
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
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    return decodePngImage(mode === "command" ? Buffer.concat(stdout) : "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array());
  };
  const decoded = await run(false);
  if (output[0] === "PNG48:-") expect(decoded.data16).toEqual(data16);
  else {
    expect(decoded.data).toEqual(Uint8Array.of(14, 247, 1, 255));
    expect(decoded.data).toEqual((await run(true)).data);
  }
  expect(input).toEqual(original);
  expect(await readFuseFile(fs, "/input.png")).toEqual(original);
});

import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "../../image-ast/src/codecs/png.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const depth of [1, 2, 4, 8, 16])
for (const regard of [false, true])
it(`${mode}: writes grayscale-alpha depth ${depth}, regard=${regard}`, async () => {
  const data16 = Uint16Array.of(3545, 3545, 3545, 30000, 63579, 63579, 63579, 170);
  const data = Uint8Array.from(data16, value => Math.round(value / 257));
  const input = encodePngImage({ width: 2, height: 1, data, data16, bitsPerSample: 16,
    format: "png", space: "b-w", channels: 2, depth: "ushort", density: 72, hasAlpha: true });
  const sentinel = Buffer.from("QA destination sentinel");
  const files = new Map([["/input.png", input], ["/output.png", sentinel]]);
  const fs = new MemoryFileSystem();
  await fs.writeFile("/input.png", input);
  await fs.writeFile("/output.png", sentinel);
  const argv = ["/input.png", ...(regard ? ["-regard-warnings"] : []),
    "-define", "png:color-type=4", "-define", `png:bit-depth=${depth}`, "/output.png"];
  const argumentValues = createCommandArguments(argv);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect(result.exitCode).toBe(depth < 8 && regard ? 1 : 0);
  expect("stderr" in result ? result.stderr : stderr).toBe(depth < 8 ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
  const output = mode === "command" || mode === "retained" ? await fs.readFile("/output.png") : files.get("/output.png")!;
  expect(Array.from(output.slice(24, 26))).toEqual([Math.max(8, depth), 4]);
  const decoded = decodePngImage(output);
  expect(depth === 16 ? decoded.data16 : decoded.data).toEqual(depth === 16 ? data16 : data);
  expect(mode === "command" || mode === "retained" ? await fs.readFile("/input.png") : files.get("/input.png")).toEqual(input);
});

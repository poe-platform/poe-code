import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "../../image-ast/src/codecs/png.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const coder of ["PNG24", "PNG32", "PNG48", "PNG64"])
for (const flags of [[], ["-regard-warnings"], ["-quiet", "-regard-warnings"]])
for (const depth of [8, 16])
it(`${mode}: ${coder} indexed${depth}, flags=${flags.join(" ")}`, async () => {
  const data = Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255);
  const input = encodePngImage({ width: 2, height: 1, data, format: "png", space: "b-w",
    channels: 1, depth: "uchar", density: 72, hasAlpha: false });
  const files = new Map([["/input.png", input]]);
  const filesystem = new MemoryFileSystem();
  await filesystem.writeFile("/input.png", input);
  const argv = ["/input.png", ...flags, "-define", "png:color-type=3", "-define", `png:bit-depth=${depth}`, `${coder}:/out.png`];
  const argumentValues = createCommandArguments(argv);
  const errors: Uint8Array[] = [];
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "buffered" ? files : { filesystem, cwd: "/" });
  expect(result.exitCode).toBe(depth === 16 && flags.includes("-regard-warnings") ? 1 : 0);
  expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe(depth === 16 && !flags.includes("-quiet")
    ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
  const output = mode === "command" || mode === "retained" ? await filesystem.readFile("/out.png") : files.get("/out.png")!;
  expect(Array.from(output.subarray(24, 26))).toEqual([depth, coder === "PNG32" || coder === "PNG64" ? 6 : 2]);
  expect(decodePngImage(output).data).toEqual(data);
});

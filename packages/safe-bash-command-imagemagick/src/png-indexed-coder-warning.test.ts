import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const coder of ["PNG24", "PNG32", "PNG48", "PNG64"])
for (const flags of [[], ["-regard-warnings"], ["-quiet", "-regard-warnings"]])
for (const depth of [undefined, 8, 16])
for (const intermediate of [false, true])
it(`${mode}: ${coder} indexed${depth}, flags=${flags.join(" ")}, intermediate=${intermediate}`, async () => {
  const data = Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255);
  const input = encodePngImage({ width: 2, height: 1, data, format: "png", space: "b-w",
    channels: 1, depth: "uchar", density: 72, hasAlpha: false });
  const files = new Map([["/input.png", input]]);
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.png", input);
  const effectiveDepth = depth ?? (coder === "PNG48" || coder === "PNG64" ? 16 : 8);
  const argv = ["/input.png", ...flags, "-define", "png:color-type=3",
    ...(depth === undefined ? [] : ["-define", `png:bit-depth=${depth}`]),
    ...(intermediate ? ["-write", `${coder}:/out.png`, "null:"] : [`${coder}:/out.png`])];
  const argumentValues = createCommandArguments(argv);
  const errors: Uint8Array[] = [];
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
  expect(result.exitCode).toBe(!intermediate && effectiveDepth === 16 && flags.includes("-regard-warnings") ? 1 : 0);
  expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe(effectiveDepth === 16 && !flags.includes("-quiet")
    ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
  const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
  expect(Array.from(output.subarray(24, 26))).toEqual([effectiveDepth, effectiveDepth === 8 ? 3 : coder === "PNG32" || coder === "PNG64" ? 6 : 2]);
  expect(decodePngImage(output).data).toEqual(data);
});

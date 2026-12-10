import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/apng/mode_palette_1bit_alpha.png.
// SHA256 2a9179d9263c2b0bb3140abce3ec1b088b06a49320c4705111599a087d22b585.
const palette = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAIAAAABAAQMAAADoGO08AAAABlBMVEUAAAAAAP+IZVZCAAAAAnRSTlP/gAgPs2oAAAAIYWNUTAAAAAIAAAABhIqj5gAAABJJREFUeJxjYBgFo2AUjALyAAAEQAAB+YUR9wAAABpmY1RMAAAAAAAAAIAAAABAAAAAAAAAAAAACgBkAAEmEi/gAAAAFmZkQVQAAAABeJxjYBgFo2AUjALyAAAEQAABa1DDIAAAABpmY1RMAAAAAgAAAIAAAABAAAAAAAAAAAAAZABkAAHthjUlAAAAG2ZkQVQAAAADeJxj+I8GGEYFRgVGBUYFiBMAAANI/C4zddOQAAAAAElFTkSuQmCC", "base64"));

it.each(["sync", "buffered", "retained"] as const)("identifies palette APNG frames and delays (%s)", async mode => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", palette);
  const files = new Map([["/input.png", palette]]);
  const input = mode === "retained" ? { filesystem: fs, cwd: "/" } : files;
  const identify = (args: string[]) => mode === "sync" ? runIdentifyCliSync(args, files, palette) : runIdentifyCli(args, input, palette);
  for (const path of ["APNG:/input.png", "apng:-"]) {
    expect(await identify(["-format", "%n %s %T %wx%h;", path])).toEqual({ exitCode: 0, stdout: "2 0 10 128x64;2 1 100 128x64;", stderr: "" });
    const summary = await identify([path]);
    expect(summary).toMatchObject({ exitCode: 0, stderr: "" });
    expect(summary.stdout.trim().split("\n").map(line => line.split(" ")[0])).toEqual([`${path}[0]`, `${path}[1]`]);
    expect(await identify(["-format", "%n %s %T;", `${path}[1,0,1]`])).toEqual({ exitCode: 0, stdout: "3 1 100;3 0 10;3 1 100;", stderr: "" });
    expect(await identify(["-ping", "-format", "%n %T;", `${path}[-1]`])).toEqual({ exitCode: 0, stdout: "1 100;", stderr: "" });
    expect(await identify(["-format", "%n %T;", `${path}[2]`])).toMatchObject({ exitCode: 1, stdout: "" });
    const verbose = await identify(["-verbose", `${path}[1]`]);
    expect(verbose).toMatchObject({ exitCode: 0, stderr: "" });
    expect(verbose.stdout).toContain("128x64");
  }
  expect(await identify(["-format", "%n %T;", "/input.png"])).toEqual({ exitCode: 0, stdout: "1 0;", stderr: "" });
  if (mode !== "sync") expect(await runMagickCli(["identify", "-format", "%n %T;", "APNG:/input.png"], input)).toEqual({ exitCode: 0, stdout: "2 10;2 100;", stderr: "" });
});

it.each(["sync", "buffered", "retained"] as const)("rejects non-APNG and truncated inputs (%s)", async mode => {
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
  for (const bytes of [png, new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n"), palette.subarray(0, -20)]) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input", bytes);
    const files = new Map([["/input", bytes]]);
    for (const path of ["APNG:/input", "APNG:/input[0]"]) {
      const args = ["-format", "%n %T", path];
      const result = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    }
  }
});

it.each([createIdentifyCommand(), createMagickCommand()])("streams APNG identify output through $name", async command => {
  const args = ["-format", "%n %T;", "APNG:-"];
  const argumentValues = createCommandArguments(command.name === "magick" ? ["identify", ...args] : args);
  let stdout = "", stderr = "";
  const fixtureFs1 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs1.destroy());
  const result = await command.execute({
    command: command.name, args: argumentValues.args, argumentValues,
    fs: (fixtureFs1), cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield palette; })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: "2 10;2 100;", stderr: "" });
});

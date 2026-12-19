import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35: transparent/red/red/red -> transparent/transparent/green/red.
const input = Buffer.from("47494638396104000100810300ff000000ff000000ff00000021f90409070003002c00000000040001000002041c4110050021f90409070003002c00000000040001000002041cc71005003b", "hex");
const format = ["-format", "%wx%h:%g:%D;", "info:/out"];
const baseline = "4x1:4x1+0+0:Background;4x1:4x1+0+0:Background;";
const optimized = "3x1:4x1+1+0:Previous;2x1:4x1+2+0:Previous;";

it("crops the first Previous frame through the buffered convert API", async () => {
  const files = new Map([["/in.gif", input]]);
  expect(await runConvertCli(["/in.gif", "-coalesce", ...format], files))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(files.get("/out"))).toBe(baseline);
  expect(await runConvertCli(["/in.gif", "-coalesce", "-layers", "OptimizeFrame", ...format], files))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(files.get("/out"))).toBe(optimized);
});

it("crops the first Previous frame through the retained magick API", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.gif", input);
  const context = { filesystem, cwd: "/" };
  expect(await runMagickCli(["/in.gif", "-coalesce", ...format], context))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(await readFuseFile(filesystem, "/out"))).toBe(baseline);
  expect(await runMagickCli(["/in.gif", "-coalesce", "-layers", "OptimizeFrame", ...format], context))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(await readFuseFile(filesystem, "/out"))).toBe(optimized);
});

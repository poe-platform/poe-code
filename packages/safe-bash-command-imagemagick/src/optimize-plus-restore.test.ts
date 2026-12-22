import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import fixture from "./optimize-plus-restore.json" with { type: "json" };

// Recorded with ImageMagick 7.1.2-37 Q16-HDRI. Consecutive Previous
// patches restore the first display without inserting clearing frames.
it.each([false, true])("OptimizePlus restores consecutive patches without extra pauses (retained=%s)", async retained => {
  const input = new Uint8Array(Buffer.from(fixture.gif, "hex"));
  const files = new Map([["/in.gif", input]]);
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.gif", input);

  const run = (args: string[]) => retained
    ? runMagickCli(args, { filesystem, cwd: "/" })
    : runConvertCli(args, files);
  const read = async (path: string) => retained ? readFuseFile(filesystem, path) : files.get(path)!;

  // Inspect the in-memory frames before any GIF encoder can alter them.
  expect(await run(fixture.patchArgs)).toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(await read("/out.meta"))).toBe(fixture.patch);

  expect(await run(fixture.args)).toMatchObject({ exitCode: 0, stderr: "" });
  for (const [path, expected] of Object.entries(fixture.expected)) {
    expect(Buffer.from(await read(path)).toString("hex")).toBe(expected);
  }
});

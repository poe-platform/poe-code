import { describe, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli, runSipsCliSync } from "./index.js";

const cases = [
  { width: 70, height: 46, args: ["-Z", "100"], expected: [100, 65] },
  { width: 70, height: 46, args: ["-Z", "33"], expected: [33, 21] },
  { width: 70, height: 46, args: ["-Z", "45"], expected: [45, 29] },
  { width: 70, height: 46, args: ["-Z", "500"], expected: [500, 328] },
  { width: 70, height: 46, args: ["-Z", "64"], expected: [64, 42] },
  { width: 70, height: 46, args: ["--resampleWidth", "33"], expected: [33, 21] },
  { width: 46, height: 70, args: ["--resampleHeightWidthMax", "33"], expected: [21, 33] },
  { width: 46, height: 70, args: ["--resampleHeight", "33"], expected: [21, 33] },
  { width: 70, height: 46, args: ["--resampleHeight", "100"], expected: [152, 100] },
  { width: 70, height: 46, args: ["--resampleHeight", "33"], expected: [50, 33] },
  { width: 70, height: 46, args: ["-z", "22", "33"], expected: [33, 22] },
  { width: 7, height: 7, args: ["-Z", "61"], expected: [61, 61] },
  { width: 7, height: 7, args: ["--resampleWidth", "61"], expected: [61, 61] },
  { width: 7, height: 7, args: ["--resampleHeight", "61"], expected: [61, 61] },
  { width: 70, height: 1, args: ["-Z", "1"], expected: [1, 1] },
  { width: 70, height: 1, args: ["--resampleWidth", "1"], expected: [1, 1] },
  { width: 1, height: 70, args: ["--resampleHeight", "1"], expected: [1, 1] }
];

describe.each(["buffered", "retained", "sync"] as const)("sips %s resize dimensions", route => {
  it.each(cases)("resizes $width x $height with $args to $expected", async ({ width, height, args, expected }) => {
    const input = await sharp({ create: { width, height, channels: 4, background: "#336699" } }).png().toBuffer();
    const argv = [...args, "/input.png", "--out", "/output.png"];
    const files = new Map([["/input.png", input]]);
    const fs = createMemoryFuseFileSystem();
    if (route === "retained") await writeFuseFile(fs, "/input.png", input);

    const result = route === "retained"
      ? await runSipsCli(argv, { filesystem:fs, cwd: "/" })
      : route === "sync" ? runSipsCliSync(argv, files) : await runSipsCli(argv, files);
    expect(result).toEqual({ exitCode: 0, stdout: "/input.png\n  /output.png\n", stderr: "" });
    const output = route === "retained" ? await readFuseFile(fs, "/output.png") : files.get("/output.png")!;
    expect(await sharp(output).metadata()).toMatchObject({ width: expected[0], height: expected[1] });
    expect(route === "retained" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")).toEqual(input);
  });
});

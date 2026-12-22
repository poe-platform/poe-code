import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and -37: the first 4x4 patch at +2+2 fills an 8x6 image.
// Later frames retain their encoded rectangles, without requiring -coalesce.
const input = Buffer.from("52494646f400000057454250565038580a00000012000000070000050000414e494d06000000000000000300414e4d462a000000010000010000030000030000070000005650384c110000002f03c000000750d07a14a5ff8188e87f0000414e4d462c000000010000000000030000030000210000005650384c130000002f03c000100f308c033546f31ff0e84144ff0300414e4d462c0000000200000100000300000300007d0000005650384c130000002f03c000100f3078233864f31ff0e84244ff0300414e4d462e000000000000010000050000030000030100005650384c150000002f05c000100f3064433b82f31ff078c74d44ff430100", "hex");

for (const retained of [false, true]) {
  it(`reports the initial WebP canvas before coalescing (retained=${retained})`, async () => {
    const files = new Map([["/in.webp", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.webp", input);
    const args = ["/in.webp", "-format", "%w,%h|%X,%Y|%T,%D;", "-write", "info:/out.meta", "null:"];
    const result = retained
      ? await runMagickCli(args, { filesystem, cwd: "/" })
      : await runConvertCli(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
    // Tick units differ between the recorded native versions; compare only geometry.
    expect(new TextDecoder().decode(metadata).split(";").filter(Boolean)
      .map(frame => frame.split("|").slice(0, 2).join("|")))
      .toEqual(["8,6|+0,+0", "4,4|+2,+0", "4,4|+4,+2", "6,4|+0,+2"]);
  });
}

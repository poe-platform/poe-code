import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI results for this exact conversion.
for (const retained of [false, true]) it.each([
  ["8", "None", "cielaba(47.0588,-42,27,0.501961)"],
  ["16", "LZW", "cielaba(47.1244,-42.1868,26.9494,0.500008)"],
])(`writes CIELab TIFF with alpha (retained=${retained}, depth=%s)`, async (depth, compression, expected) => {
  const files = new Map<string, Uint8Array>();
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const context = retained ? { filesystem, cwd: "/" } : files;
  const result = await runConvertCli(["xc:rgba(32,128,64,0.5)", "-colorspace", "Lab", "-depth", depth!, "-compress", compression!, "/out.tiff"], context);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  const bytes = retained ? await readFuseFile(filesystem, "/out.tiff") : files.get("/out.tiff")!;
  expect(decodeImage(bytes)).toMatchObject({ magickColorspace: "CIELab", hasAlpha: true });
  expect(runConvertCliSync(["/out.tiff", "-format", "%[pixel:p{0,0}]", "info:"], new Map([["/out.tiff", bytes]])))
    .toMatchObject({ exitCode: 0, stderr: "", stdout: expected });
});

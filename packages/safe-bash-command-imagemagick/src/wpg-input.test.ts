import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import fixture from "../../image-ast/src/fixtures/wpg.json" with { type: "json" };
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

for (const retained of [false, true]) {
  it(`converts and identifies WPG by filename and explicit coder (retained=${retained})`, async () => {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>([["/input.wpg", Buffer.from(fixture.input, "base64")]]);
    await writeFuseFile(fs, "/input.wpg", files.get("/input.wpg")!);
    const context = retained ? { filesystem: fs, cwd: "/" } : files;
    for (const prefix of ["", "wpg:", "WPG:"]) {
      expect(await runConvertCli([`${prefix}/input.wpg`, "-depth", "8", "/out.png"], context)).toMatchObject({ exitCode: 0, stderr: "" });
      const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
      expect(image).toMatchObject({ width: 64, height: 64 });
      for (const { x, y, rgba } of fixture.samples) expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
      for (const flags of [[], ["-ping"]]) expect(await runIdentifyCli([...flags, "-format", "%m %w %h;", `${prefix}/input.wpg`], context))
        .toEqual({ exitCode: 0, stdout: "WPG 64 64;", stderr: "" });
    }
  });
}

it("keeps synchronous WPG conversion and identify in parity", () => {
  const files = new Map<string, Uint8Array>([["input.wpg", Buffer.from(fixture.input, "base64")]]);
  expect(runConvertCliSync(["wpg:input.wpg", "-depth", "8", "out.png"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(decodeImage(files.get("out.png")!)).toMatchObject({ width: 64, height: 64 });
  expect(runIdentifyCliSync(["-format", "%m %w %h;", "wpg:input.wpg"], files)).toEqual({ exitCode: 0, stdout: "WPG 64 64;", stderr: "" });
});

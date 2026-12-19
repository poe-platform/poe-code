import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import fixtures from "../../image-ast/src/fixtures/dcx.json" with { type: "json" };
import { runConvertCli, runIdentifyCli } from "./index.js";

// The first DCX page is the independently recorded four-plane PCX input.
for (const retained of [false, true]) {
  it(`converts and identifies PCX alpha by filename and coder (retained=${retained})`, async () => {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    const input = Buffer.from(fixtures.input, "base64").subarray(4100);
    const files = new Map<string, Uint8Array>([["/input.pcx", input]]);
    await writeFuseFile(fs, "/input.pcx", input);
    const context = retained ? { filesystem: fs, cwd: "/" } : files;
    for (const prefix of ["", "pcx:"]) {
      expect(await runConvertCli([`${prefix}/input.pcx`, "-depth", "8", "/out.png"], context))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
      expect(image).toMatchObject({ width: 64, height: 64, hasAlpha: true });
      for (const { x, y, rgba } of fixtures.samples) {
        expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
      }
      expect(await runIdentifyCli(["-format", "%m %w %h;", `${prefix}/input.pcx`], context))
        .toEqual({ exitCode: 0, stdout: "PCX 64 64;", stderr: "" });
    }
  });
}

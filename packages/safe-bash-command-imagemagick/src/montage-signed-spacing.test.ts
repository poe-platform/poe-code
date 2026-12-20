import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMontageCli } from "./index.js";
import fixtures from "./fixtures/montage-signed-spacing.json" with { type: "json" };

for (const retained of [false, true]) {
  describe(retained ? "retained magick montage" : "Map montage", () => {
    it.each(fixtures.cases)("preserves $spacing spacing with $tile tiles, $gravity gravity and $background background", async ({ tile, gravity, spacing, background, png }) => {
      const files = new Map(fixtures.inputs.map((hex, index) => [`/in${index}.png`, Buffer.from(hex, "hex")]));
      const args = [...files.keys(), "-tile", tile, "-geometry", `4x4${spacing}>`, "-gravity", gravity,
        "-background", background, "png64:/out.png"];
      let output: Uint8Array;
      if (retained) {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const result = await runMagickCli(["montage", ...args], { filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = await readFuseFile(filesystem, "/out.png");
      } else {
        const result = await runMontageCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = files.get("/out.png")!;
      }
      const actual = decodeImage(output);
      const expected = decodeImage(Buffer.from(png, "hex"));
      expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
      expect(actual.data16).toBeDefined();
      expect(actual.data16).toEqual(expected.data16);
    });
  });
}

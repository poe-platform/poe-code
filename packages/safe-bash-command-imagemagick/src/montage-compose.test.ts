import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

  for (const geometry of ["1x1+0+0", "+0+0"]) {
    it.each([
      { options: [], background: "blue", color: "#ff000080", hex: "80007fff" },
      { options: ["-compose", "Over"], background: "blue", color: "#ff000080", hex: "80007fff" },
      { options: ["-compose", "Copy"], background: "blue", color: "#ff000080", hex: "ff0000ff" },
      { options: ["-compose", "Copy"], background: "none", color: "#ff000080", hex: "ff000080" },
      { options: ["-compose", "Multiply"], background: "blue", color: "red", hex: "000000ff" },
      { options: ["-compose", "mUlTiPlY"], background: "blue", color: "red", hex: "000000ff" },
      { options: ["-compose", "Copy", "+compose"], background: "blue", color: "#ff000080", hex: "80007fff" },
    ])(`sync composes ${geometry} tiles: $options over $background`, async ({ options, background, color, hex }) => {

      const files = new Map<string, Uint8Array>();
      // File inputs exercise the PNG shortcut when geometry only sets offsets.
      const tile = encodeImage({ width: 1, height: 1, channels: 4, depth: "uchar", space: "srgb", format: "png", density: 72, hasAlpha: true,
        data: Uint8Array.of(255, 0, 0, color === "red" ? 255 : 128) }, { format: "png" }).data;
      files.set("tile.png", tile);

      const args = ["-geometry", geometry, "-tile", "x1", "-background", background, ...options,
        geometry === "+0+0" ? "tile.png" : `xc:${color}`, "png:-"];
      let output: Uint8Array;
      {
        const result = runMontageCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = result.stdoutBytes!;
      }
      expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(hex);
    });
  }

  it.each([
    { options: ["-compose"], error: "missing argument for -compose" },
    { options: ["-compose", "banana"], error: "unrecognized compose operator 'banana'" },
  ])(`sync rejects invalid composition without overwriting output: $options`, async ({ options, error }) => {
    const keep = Uint8Array.of(1, 2, 3);
    const files = new Map([["out.png", keep]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.png", keep);
    const args = ["xc:red", "out.png", ...options];
    {
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
    }
    expect(files.get("out.png")).toEqual(keep);
    expect(await readFuseFile(fs, "/out.png")).toEqual(keep);
  });

it(`sync clips Copy to each tile, preserving neighboring tiles and padding`, async () => {
  const args = ["-geometry", "1x1+1+0", "-tile", "x1", "-background", "none", "-compose", "Copy", "xc:red", "xc:lime", "png:-"];
  const files = new Map<string, Uint8Array>();

  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodeImage(result.stdoutBytes!);
  expect([image.width, image.height]).toEqual([6, 1]);
  expect([...image.data]).toEqual([0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0, 0]);
});

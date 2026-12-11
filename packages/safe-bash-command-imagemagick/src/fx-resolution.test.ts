import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const tile = Buffer.from("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
// PNG pHYs: 3937 x 7874 pixels/meter, corresponding to 100 x 200 DPI.
const tagged = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAA9hAAAewgEw8YEEAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");

  it.each([
    { path: "/tile.ppm", bytes: tile, stdout: "0|0" },
    { path: "/tagged.png", bytes: tagged, stdout: "39.37|78.74" }
  ])(`exposes both FX resolution axes (sync): $path`, async ({ path, bytes, stdout }) => {
    const files = new Map([[path, bytes]]);

    const args = ["-format", "%[fx:resolution.x]|%[fx:resolution.y]", path];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout, stderr: "" });
  });

  it("uses independent resolution axes in pixel FX arithmetic (" + "sync" + ")", async () => {
    const files = new Map([["/input.png", tagged]]);

    const args = ["/input.png", "-fx", "resolution.x/resolution.y", "/out.png"];
    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("/out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual([128, 128, 128, 255]);
  });

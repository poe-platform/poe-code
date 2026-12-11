import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runCompositeCli, runCompositeCliSync } from "./index.js";

  // ImageMagick 7.1.2-32 references; 7.1.2-31 omitted alpha normalization.
  it.each([
    { sourceAlpha: 128, destinationAlpha: 102, expected: [255, 128, 188, 179] },
    { sourceAlpha: 0, destinationAlpha: 102, expected: [30, 100, 220, 102] },
    { sourceAlpha: 128, destinationAlpha: 0, expected: [255, 255, 255, 128] },
    { sourceAlpha: 255, destinationAlpha: 0, expected: [200, 20, 50, 255] },
    { sourceAlpha: 0, destinationAlpha: 0, expected: [255, 255, 255, 0] },
  ])(`DivideDst matches native via sync alpha=$sourceAlpha/$destinationAlpha`, async ({ sourceAlpha, destinationAlpha, expected }) => {
    const files = new Map<string, Uint8Array>();

    for (const [path, pixels] of [
      ["/overlay.png", [200, 20, 50, sourceAlpha]],
      ["/base.png", [30, 100, 220, destinationAlpha]],
    ] as const) {
      const bytes = await sharp(new Uint8Array(pixels), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
      files.set(path, bytes);

    }
    const args = ["-compose", "DivideDst", "/overlay.png", "/base.png", "/out.png"];
    const result = runCompositeCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect([...decodeImage(files.get("/out.png")!).data]).toEqual(expected);
  });

it("DivideDst matches native opaque pixels and zero divisors", async () => {
  const source: number[] = [], destination: number[] = [];
  for (const value of [0, 1, 128, 255]) {
    const sa = 255, da = 255;
    source.push(200, value, 50, sa, 0, 20, 255, sa);
    destination.push(30, 100, 220, da, 0, 0, 255, da);
  }
  const overlay = await sharp(new Uint8Array(source), { raw: { width: 8, height: 1, channels: 4 } }).png().toBuffer();
  const base = await sharp(new Uint8Array(destination), { raw: { width: 8, height: 1, channels: 4 } }).png().toBuffer();
  const files = new Map([["overlay.png", overlay], ["base.png", base]]);
  expect((await runCompositeCli(["-compose", "DivideDst", "overlay.png", "base.png", "out.png"], files)).exitCode).toBe(0);
  expect(decodeImage(files.get("out.png")!).data).toEqual(new Uint8Array([255,0,58,255,0,20,255,255,255,3,58,255,0,20,255,255,255,255,58,255,0,20,255,255,255,255,58,255,0,20,255,255]));
});

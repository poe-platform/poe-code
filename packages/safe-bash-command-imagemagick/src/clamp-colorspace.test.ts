import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  // Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 output after returning to sRGB.
  it.each([
    { space: "Lab", channel: "R", clamp: true, expected: "3b3858c0" },
    { space: "HSL", channel: "R", clamp: true, expected: "536342c0" },
    { space: "Lab", channel: "RGB", clamp: true, expected: "0091c2c0" },
    { space: "Lab", channel: "A", clamp: true, expected: "46426340" },
    { space: "HSL", channel: "A", clamp: true, expected: "46426340" },
    { space: "Lab", channel: "R", clamp: false, expected: "464263c0" },
    { space: "HSL", channel: "R", clamp: false, expected: "464263c0" },
    { space: "sRGB", channel: "A", clamp: true, expected: "46426340" },
  ])(`sync: $space $channel clamp=$clamp`, async ({ space, channel, clamp, expected }) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#464263c0", "-colorspace", space, "-channel", channel,
      "-evaluate", "multiply", "4", ...(clamp ? ["-clamp"] : []), "-evaluate", "divide", "4",
      "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];
    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
  });

  for (const selection of ["region", "write-mask"] as const) {
    it.each([
      { space: "HSL", expected: "465689404936cabfad" },
      { space: "Lab", expected: "4656890091c2cabfad" },
    ])(`sync: $space clamp respects ${selection}`, async ({ space, expected }) => {
      const mask = Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([255, 0, 255])]);
      const files = new Map<string, Uint8Array>([["/mask.pgm", mask]]);

      const args = ["xc:#465689", "xc:#796589", "xc:#cabfad", "+append",
        "-colorspace", space, "-channel", "RGB", "-evaluate", "multiply", "4",
        ...(selection === "region" ? ["-region", "1x1+1+0"] : ["-write-mask", "/mask.pgm"]),
        "-clamp", selection === "region" ? "+region" : "+write-mask",
        "-evaluate", "divide", "4", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:/out"];
      const result = runConvertCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = files.get("/out")!;
      expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
  }

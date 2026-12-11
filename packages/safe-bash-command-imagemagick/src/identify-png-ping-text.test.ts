import { expect, it } from "vitest";

import { readImageMetadata } from "@poe-code/image-ast";
import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

// WPT a785869af4629047f4ba3a2682c950f9cbb16d4c, css/CSS2/backgrounds/support/0000fe_color.png.
// Native ImageMagick 7.1.2-32 omits Software during ping but retains gamma and PLTE.
const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAA8AAAAPCAMAAAAMCGV4AAAABGdBTUEAALGPC/xhBQAAAwBQTFRFAAD+AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAXFDP7AAAABh0RVh0U29mdHdhcmUAUGFpbnQuTkVUIHYzLjMxN4N3hgAAAAxJREFUGFdjYBhZAAAA8AABrE5OwQAAAABJRU5ErkJggg==", "base64");
const textStart = original.indexOf("tEXt") - 4;
const textEnd = textStart + original.readUInt32BE(textStart) + 12;
const text = original.subarray(textStart, textEnd);
const withoutText = Buffer.concat([original.subarray(0, textStart), original.subarray(textEnd)]);
const afterIdat = Buffer.concat([withoutText.subarray(0, -12), text, withoutText.subarray(-12)]);

for (const [name, bytes] of [["original", original], ["after IDAT", afterIdat], ["no text", withoutText]] as const)
    it.each([
      { options: ["-ping"], ping: true, regard: false },
      { options: ["-regard-warnings", "-ping"], ping: true, regard: true },
      { options: ["-ping", "+ping"], ping: false, regard: false },
      { options: ["-ping", "-verbose"], ping: false, regard: false }
    ])(`PNG text availability (sync, ${name}, $options)`, async ({ options, ping, regard }) => {
      const files = new Map([["/input.png", bytes]]);

      const args = [...options, "-format", "%[Software]|%[gamma]|%[png:PLTE.number_colors]", "/input.png"];

      const result = runIdentifyCliSync(args, files);
      const missing = ping || name === "no text";
      expect(result).toEqual({ exitCode: missing && regard ? 1 : 0,
        stdout: `${missing ? "" : "Paint.NET v3.31"}|0.45455|256`,
        stderr: missing ? "identify: unknown image property '%[Software]'\n" : "" });
    });

it.each([false, true])("conversion preserves PNG text unless stripped (%s)", strip => {
  const files = new Map([["/input.png", original]]);
  expect(runMagickCliSync(["/input.png", ...(strip ? ["-strip"] : []), "/output.png"], files).exitCode).toBe(0);
  expect(readImageMetadata(files.get("/output.png")!).properties?.Software).toBe(strip ? undefined : "Paint.NET v3.31");
});

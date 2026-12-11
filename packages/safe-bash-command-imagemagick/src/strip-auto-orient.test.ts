import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

// Distinct RGBA pixels in a 5x3 PNG with EXIF RightTop orientation.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAUAAAADCAYAAABbNsX4AAAAGmVYSWZJSSoACAAAAAEAEgEDAAEAAAAGAAAAAAAAALdIESkAAABKSURBVHicAT8AwP8ABj51rTdupt1nn9YNl88GPsj/N24A+DBnnihgl89ZkMj/icH4L7nxKGAA6iFZkBpRicBKgrnxe7LqIaviGlG+uB9K4cQBrAAAAABJRU5ErkJggg==", "base64");

  it.each([
    ["-strip", "-auto-orient"],
    ["-auto-orient", "-strip"],
    ["-strip", "-auto-orient", "-auto-orient"],
    ["+profile", "exif", "-auto-orient"]
  ])(`preserves stripped orientation for pixel transforms (sync): %j`, async (...options) => {
    const files = new Map([["/input.png", input as Uint8Array]]);

    const args = ["/input.png", ...options, "-write", "PNG32:/snapshot.png", "PNG32:/output.png"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const pixels = new Uint8Array([234,33,89,144,248,48,103,158,6,62,117,173,26,81,137,192,40,96,151,207,55,110,166,221,74,130,185,241,89,144,200,255,103,159,214,13,123,178,234,33,137,193,248,47,151,207,6,62,171,226,26,81,185,241,40,96,200,255,55,110]);
    for (const path of ["/snapshot.png", "/output.png"]) {
      const output = files.get(path)!;
      expect(decodeImage(output)).toMatchObject({ width: 3, height: 5, orientation: 1, data: pixels });
      if (options.includes("-strip")) expect(new TextDecoder("latin1").decode(output)).not.toContain("eXIf");
    }
  });

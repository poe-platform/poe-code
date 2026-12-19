import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { runConvertCli } from "./index.js";

// ImageMagick/libwebp: two 8x8 lossless frames, red then blue, 70/190 ms, loop 3.
const input = new Uint8Array(Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAD/////AwBBTk1GKAAAAAAAAAAAAAcAAAcAAEYAAAJWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAL4AAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA=", "base64"));

for (const source of ["solid", "webp", "coalesced"] as const) {
  for (const write of [false, true]) {
    it(`writes lossless depth-8 animation (${source}, write=${write})`, async () => {
      const files = new Map([["/input.webp", input]]);
      const args = source === "solid"
        ? ["-size", "4x4", "-delay", "7", "xc:red", "-size", "4x4", "-delay", "19", "xc:blue", "-loop", "3"]
        : ["/input.webp", ...(source === "coalesced" ? ["-coalesce"] : [])];
      expect(await runConvertCli([
        ...args, "-depth", "8", "-define", "webp:lossless=true",
        ...(write ? ["-write", "/output.webp", "null:"] : ["/output.webp"])
      ], files)).toMatchObject({ exitCode: 0, stderr: "" });
      const output = files.get("/output.webp")!;
      const size = source === "solid" ? 4 : 8;
      expect(readImageMetadata(output)).toMatchObject({ width: size, pages: 2, height: size, delay: [70, 190], loop: 3 });
      for (const [page, color] of [[0, [255, 0, 0, 255]], [1, [0, 0, 255, 255]]] as const) {
        expect(decodeImage(output, { page }).data).toEqual(Uint8Array.from(Array.from({ length: size * size }, () => color).flat()));
      }
    });
  }
}

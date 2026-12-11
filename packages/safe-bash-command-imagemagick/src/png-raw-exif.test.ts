import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";

import { runMagickCliSync } from "./index.js";

// Pillow's raw EXIF profile on an asymmetric two-pixel PNG.
const header = Buffer.from("00000002000000010802000000", "hex");
const input = new Uint8Array(Buffer.concat([
  PNG_SIGNATURE, makeChunk("IHDR", header),
  makeChunk("tEXt", Buffer.from("Raw profile type exif\0\nexif\n      32\n4578696600004d4d002a00000008000101120003000000010003000000000000\n")),
  makeChunk("IDAT", deflateSync(Uint8Array.of(0, 255, 0, 0, 0, 0, 255))),
  makeChunk("IEND", new Uint8Array())
]));

  it(`identifies raw PNG EXIF and normalizes it after auto-orient (sync)`, async () => {

    const files = new Map([["/input.png", input]]);
    const run = async (args: string[]) => {
      return runMagickCliSync(args, files);
    };
    const format = "%[orientation]|%[exif:*]";
    expect(await run(["identify", "-format", format, "/input.png"]))
      .toEqual({ exitCode: 0, stdout: "BottomRight|exif:Orientation=3\n", stderr: "" });
    expect(await run(["/input.png", "-auto-orient", "/output.png"]))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("/output.png")!;
    const decoded = decodeImage(output);
    expect(decoded).toMatchObject({ width: 2, height: 1, orientation: 1 });
    expect(Array.from(decoded.data)).toEqual([0, 0, 255, 255, 255, 0, 0, 255]);
    expect(await run(["identify", "-format", format, "/output.png"]))
      .toEqual({ exitCode: 0, stdout: "TopLeft|exif:Orientation=1\n", stderr: "" });
    expect(await run(["/output.png", "-auto-orient", "/again.png"]))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const again = files.get("/again.png")!;
    expect(decodeImage(again).data).toEqual(decoded.data);
  });

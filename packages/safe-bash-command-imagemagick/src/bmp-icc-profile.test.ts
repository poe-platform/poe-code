import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const tagged = readFileSync(new URL("./fixtures/append-icc-tagged.png", import.meta.url));
const profile = readImageMetadata(tagged).icc!;
// ImageMagick 7.1.2-35: tagged PNG, -type TrueColor -compress none bmp:-.
const input = new Uint8Array(readFileSync(new URL("./fixtures/bmp-icc-native.bmp", import.meta.url)));
const expected = Uint8Array.from(Array.from({ length: 6 }, () => [240, 64, 16, 255]).flat());

it("reads the independently encoded V5 profile as BMP metadata", () => {
  expect(profile.length).toBeGreaterThan(128);
  expect(readImageMetadata(input).icc).toEqual(profile);
  expect(decodeImage(input).data).toEqual(expected);
});

for (const strip of [false, true]) {
  it("preserves BMP V5 profile bytes and pixels (sync, strip=" + strip + ")", () => {
    const files = new Map([["/in.bmp", input]]);
    const result = runConvertCliSync(["/in.bmp", ...(strip ? ["-strip"] : []), "/out.png"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = files.get("/out.png")!;
    expect(readImageMetadata(output).icc).toEqual(strip ? undefined : profile);
    expect(decodeImage(output).data).toEqual(expected);
  });
}

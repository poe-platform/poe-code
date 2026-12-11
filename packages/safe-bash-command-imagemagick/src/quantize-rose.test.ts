import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick PerlMagick/t/input.gif at a2f899788762a57a6a1ff8855c822ce373eb2348.
// Expected Riemersma: ImageMagick 7.1.2-32 Q16-HDRI, CacheShift=2
// (the non-Apple setting). Native Apple builds use CacheShift=3 and differ
// on 80 pixels. No-dither and decoded input are identical on both builds.
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/quantize-rose-${name}`, import.meta.url)));
const gif = fixture("input.gif"), png = fixture("native-input.png");
const riemersma = decodeImage(fixture("native-riemersma.png"));
const nodither = decodeImage(fixture("native-nodither.png"));

it("decodes the GIF and lossless PNG control identically", () => {
    expect(decodeImage(gif).data).toEqual(decodeImage(png).data);
});

    for (const input of [gif, png]) {
        for (const dither of [[], ["-dither", "Riemersma"], ["+dither"]]) {
            for (const format of ["png", "gif"]) {
                it(`matches native rose assignments (sync, ${input === gif ? "GIF" : "PNG"}, ${dither.join(" ") || "default"}, ${format})`, async () => {

                    const files = new Map([["/in", input]]);

                    const output = `/out.${format}`;
                    const argv = ["/in", ...dither, "-colors", "8", output];

                    const result = runMagickCliSync(argv, files);
                    expect(result.exitCode).toBe(0);
                    expect(result.stderr).toBe("");
                    const actual = decodeImage(files.get(output)!);
                    const expected = dither[0] === "+dither" ? nodither : riemersma;
                    expect([actual.width, actual.height]).toEqual([70, 46]);

                    expect(actual.data.filter((value, i) => value !== expected.data[i]).length).toBe(0);
                });
            }
        }
    }

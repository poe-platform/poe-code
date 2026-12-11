import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: automatic PNG preserves interpolated RGBA16.

for (const repeats of [1, 300])
for (const { coder, depth, expected, options, identity } of [
    { coder: "png", options: [], identity: false, depth: 16, expected: "5dfe853a7b9d77fc31b192c29041b254" },
    { coder: "PNG64", options: [], identity: false, depth: 16, expected: "5dfe853a7b9d77fc31b192c29041b254" },
    { coder: "PNG32", options: [], identity: false, depth: 8, expected: "5e5e85857b7b7878313192929090b2b2" },
    { coder: "PNG00", options: [], identity: false, depth: 16, expected: "5dfe853a7b9d77fc31b192c29041b254" },
    { coder: "png", options: ["-depth", "8"], identity: false, depth: 1, expected: "5e5e85857b7b7878313192929090b2b2" },
    { coder: "png", options: [], identity: true, depth: 1, expected: "17173e3e5959ffffb5b568682929ffff" },
])
it(`preserves CLUT PNG samples (sync, ${coder}, ${options}, identity=${identity}, repeats=${repeats})`, async () => {
    const argv = ["xc:#173e5970", "xc:#b56829cf", "+append", ...(repeats === 1 ? [] : ["-duplicate", String(repeats - 1), "+append"]),
        "(", ...(identity ? ["xc:black", "xc:white"] : ["xc:#7258b433", "xc:#2ba761cf"]), "+append", ")", "-clut", ...options,
        `${coder}:${"/out.png"}`];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out.png")!;
    expect([...output.slice(24, 26)]).toEqual([depth, depth === 1 ? 3 : 6]);
    const image = decodeImage(output);
    expect([image.width, image.height]).toEqual([2 * repeats, 1]);
    const samples = image.data16 ?? Uint16Array.from(image.data, value => value * 257);
    const actual = Array.from(samples, value => value.toString(16).padStart(4, "0")).join("");
    expect(actual).toBe(expected.repeat(repeats));
});

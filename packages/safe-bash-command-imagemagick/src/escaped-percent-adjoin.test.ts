import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick keeps both P6 frames in one file when the pattern contains %%.
const red = "50360a3120310a3235350aff0000", lime = "50360a3120310a3235350a00ff00";

for (const write of [false, true])
for (const [pattern, split, expected] of [
    ["out-%%-%d.ppm", false, { "out-%-0.ppm": red + lime }],
    ["out-%%-%d.ppm", true, { "out-%-0.ppm": red, "out-%-1.ppm": lime }],
    ["out-%d.ppm", false, { "out-0.ppm": red, "out-1.ppm": lime }],
    ["out-%d-%%.ppm", false, { "out-0-%.ppm": red + lime }],
    ["out-%%%02d.ppm", false, { "out-%00.ppm": red + lime }],
] as const)
it(`preserves percent-pattern frame grouping: sync, write=${write}, split=${split}, ${pattern}`, async () => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:red", "xc:lime", "-depth", "8", ...(split ? ["+adjoin"] : []), ...(write ? ["-write", pattern, "+append", "rgb:-"] : [pattern])];
    let stdout: Uint8Array;
    {
        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        stdout = result.stdoutBytes ?? new Uint8Array();
    }
    expect(Buffer.from(stdout).toString("hex")).toBe(write ? "ff000000ff00" : "");

    expect(Object.fromEntries([...files].map(([name, bytes]) => [name, Buffer.from(bytes).toString("hex")]))).toEqual(expected);
});

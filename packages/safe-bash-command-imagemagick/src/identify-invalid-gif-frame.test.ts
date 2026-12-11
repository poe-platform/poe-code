import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

// Two frames, 2x1 and 1x1. ImageMagick 7.1.2-35 rejects frame 2 and continues the batch.
const gif = Uint8Array.from(Buffer.from("R0lGODlhAgABAPAAAAD/AAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgABAAACAgQKACH5BAAAAAAALAAAAAABAAEAgP8AAAAAAAICRAEAOw==", "base64"));

it.each([
    { inputs: ["clip.gif[2]", "a.ppm"], stdout: "1x1;", invalid: true },
    { inputs: ["b.ppm", "clip.gif[2]", "a.ppm"], stdout: "2x1;1x1;", invalid: true },
    { inputs: ["clip.gif[2]"], stdout: "", invalid: true },
    { inputs: ["clip.gif[0]", "a.ppm"], stdout: "2x1;1x1;", invalid: false }
])(`validates single GIF frame indices without dropping other inputs (sync): $inputs`, async ({ inputs, stdout: expectedStdout, invalid }) => {
    const files = new Map([
        ["clip.gif", gif],
        ["a.ppm", new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n")],
        ["b.ppm", new TextEncoder().encode("P3\n2 1\n255\n0 255 0 0 255 0\n")]
    ]);

    const args = ["-format", "%wx%h;", ...inputs];

    const result = runIdentifyCliSync(args, files);
    expect(result.stdout).toBe(expectedStdout);
    expect(result.exitCode).toBe(invalid ? 1 : 0);
    if (invalid) expect(result.stderr).toContain("invalid image index 2");
    else expect(result.stderr).toBe("");
});

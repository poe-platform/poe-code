import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const working of [false, true])
it.each([
    { method: "background", expected: "5aff82ff5aff82ff" },
    { method: "edge", expected: "5a6e82ff5a6e82ff" },
    { method: undefined, expected: "5a6e82ff5a6e82ff" },
])(`includes virtual pixels in diamond dilation (sync, working=${working}, $method)`, async ({ method, expected }) => {
    // ImageMagick 7.1.2-35 Q16-HDRI reference: lime supplies the green maximum.
    const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);
    const files = new Map([["/in.ppm", input]]);

    const args = ["/in.ppm", "-alpha", "set", ...(working ? ["-evaluate", "Add", "0"] : []),
        "-background", "lime", ...(method ? ["-virtual-pixel", method] : []),
        "-morphology", "Dilate", "Diamond:1",
        // Later settings must not change the queued morphology operation.
        "-background", "blue", "-virtual-pixel", "edge", "-depth", "8", "rgba:-"];
    const stdout = "", stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
    expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
        ? Buffer.from(result.stdoutBytes).toString("hex") : stdout).toBe(expected);
});

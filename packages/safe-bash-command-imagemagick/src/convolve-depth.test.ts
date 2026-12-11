import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    { kernel: undefined, expected: "1234234534569876abcddef0" },
    { kernel: "0,0,0,0,1,0,0,0,0", expected: "1234234534569876abcddef0" },
    { kernel: "0,0,0,1,1,1,0,0,0", expected: "3ef550c86d346bb57e4aa612" },
])(`preserves 16-bit RGB convolution samples (sync, $kernel)`, async ({ kernel, expected }) => {
    // Native ImageMagick 7.1.2-35 Q16-HDRI, exact RGB16 stdout bytes.
    const input = Buffer.from("50360a3220310a36353533350a1234234534569876abcddef0", "hex");
    const files = new Map([["/in.ppm", input]]);

    const args = ["/in.ppm", ...(kernel ? ["-convolve", kernel] : []), "-depth", "16", "-endian", "MSB", "rgb:-"];
    const stdout = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, String(result.stderr)).toBe(0);
    expect(result.stderr).toBe("");
    expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
        ? Buffer.from(result.stdoutBytes).toString("hex") : stdout).toBe(expected);
});

import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const [input, success] of [
        ["in.ppm", false], ["in.PPM", false], ["ppm:in.tga", false],
        ["tga:in.ppm", true], ["in.tga", true], ["ppm", true],
    ] as const) {
        it(`respects the PPM filename and explicit TGA coder (sync, ${input})`, async () => {
            const fixture = Uint8Array.from(Buffer.from("0000020000000000000000000300020018000000ff00ff00ff0000332211776655aa9988", "hex"));
            const path = input.slice(input.indexOf(":") + 1);
            const files = new Map([[path, fixture]]);

            const args = [input, "-format", "%wx%h", "info:"];
            let stdout = "", stderr = "", exitCode: number;
            {
                const result = runConvertCliSync(args, files);
                ({ stdout, stderr, exitCode } = result);
            }
            expect(exitCode).toBe(success ? 0 : 1);
            expect(stdout).toBe(success ? "3x2" : "");
            if (success) expect(stderr).toBe("");
            else expect(stderr).toContain("improper image header");
        });
    }

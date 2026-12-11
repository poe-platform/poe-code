import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI references, compared as 8-bit RGBA bytes.

    it.each([
        { name: "translucent composite", inputs: ["-size", "1x1", "xc:#aa443380", "xc:#2468acb0"], compose: "Freeze", operation: ["-composite"], expected: "000000ce" },
        { name: "opaque composite", inputs: ["-size", "1x1", "xc:#aa4433", "xc:#2468ac"], compose: "Freeze", operation: ["-composite"], expected: "000078ff" },
        { name: "bright composite", inputs: ["-size", "1x1", "xc:#94daf5", "xc:#f6cc83"], compose: "Freeze", operation: ["-composite"], expected: "fef3c0ff" },
        { name: "offset flatten", inputs: ["-size", "3x1", "xc:#aa443380", "(", "-size", "2x1", "xc:#2468acb0", "-repage", "3x1+1+0", ")", "-background", "#33553370"], compose: "Freeze", operation: ["-flatten"], expected: "0000006f000000c7000000c7" },
        { name: "Over control", inputs: ["-size", "1x1", "xc:#aa443380", "xc:#2468acb0"], compose: "Over", operation: ["-composite"], expected: "3d6196d8" },
        { name: "Dst control", inputs: ["-size", "1x1", "xc:#aa443380", "xc:#2468acb0"], compose: "Dst", operation: ["-composite"], expected: "aa443380" },
    ])(`sync: $name`, async ({ inputs, compose, operation, expected }) => {

        const files = new Map<string, Uint8Array>();

        const argv = [...inputs, "-compose", compose, ...operation, "-depth", "8", "rgba:-"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.alloc(0);
        expect(output.toString("hex")).toBe(expected);
    });

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 4x3 gray:- bytes in row order.

    it.each([
        { radii: "2x1", expected: "ffb6b6ffbf4040bfffb6b6ff" },
        { radii: "2x1,1", expected: "ffb6b6ffbf4040bfffb6b6ff" },
        { radii: "2", expected: "ffb6b6ffbf4040bfffb6b6ff" },
        { radii: "2,1", expected: "ffffffffbf4040bfffffffff" },
    ])(`sync: reads gradient:radii=$radii`, async ({ radii, expected }) => {
        const argv = ["-size", "4x3", "-define", `gradient:radii=${radii}`, "radial-gradient:black-white", "-depth", "8", "gray:-"];

        const files = new Map<string, Uint8Array>();

        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString("hex")).toBe(expected);
    });

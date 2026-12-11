import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 4x3 gray bytes in row order.

    it.each([
        { options: [], expected: "ffbebeffff5555ffffbebeff" },
        { options: ["-define", "gradient:direction=East"], expected: "ff5555ffffbebeffffffffff" },
        { options: ["-define", "gradient:direction=West"], expected: "00aaffffaaf0ffffffffffff" },
        { options: ["-define", "gradient:direction=North"], expected: "00aaffffaaf0ffffffffffff" },
        { options: ["-define", "gradient:direction=South"], expected: "aaf0ffff00aaffffaaf0ffff" },
        { options: ["-define", "gradient:direction=NorthEast"], expected: "ff5555ffffbebeffffffffff" },
        { options: ["-define", "gradient:direction=NorthWest"], expected: "00aaffffaaf0ffffffffffff" },
        { options: ["-define", "gradient:direction=SouthEast"], expected: "ffbebeffff5555ffffbebeff" },
        { options: ["-define", "gradient:direction=SouthWest"], expected: "aaf0ffff00aaffffaaf0ffff" },
        { options: ["-define", "gradient:direction=Center"], expected: "ffbebeffff5555ffffbebeff" },
        { options: ["-define", "gradient:direction=bogus"], expected: "ffbebeffff5555ffffbebeff" },
        { options: ["-define", "gradient:center=0,0"], expected: "00aaffffaaf0ffffffffffff" },
        { options: ["-define", "gradient:direction=East", "-define", "gradient:center=0,0"], expected: "00aaffffaaf0ffffffffffff" },
        { options: ["-define", "gradient:direction=East", "-define", "gradient:angle=0"], expected: "ff5555ffffbebeffffffffff" },
        { options: ["-define", "gradient:direction=East", "-define", "gradient:vector=0,0,2,0"], expected: "aa00aafff0aaf0ffffffffff" },
        { options: ["-define", "gradient:direction=East", "+define", "gradient:direction"], expected: "ffbebeffff5555ffffbebeff" },
    ])(`sync: radial gradient $options`, async ({ options, expected }) => {
        const argv = ["-size", "4x3", ...options, "radial-gradient:black-white", "-depth", "8", "gray:-"];

        const files = new Map<string, Uint8Array>();

        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString("hex")).toBe(expected);
    });

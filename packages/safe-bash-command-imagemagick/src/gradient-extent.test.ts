import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 4x3 gray:- bytes in row order.
const diagonal = "003b76b127629dd84e89c4ff";
const vertical = "0000000080808080ffffffff";

    it.each([
        { options: ["-define", "gradient:extent=ellipse"], input: "gradient", expected: diagonal },
        { options: ["-define", "gradient:extent=minimum"], input: "gradient", expected: diagonal },
        { options: [], input: "gradient", expected: vertical },
        { options: ["-define", "gradient:vector=0,0 3,2"], input: "gradient", expected: diagonal },
        { options: ["-define", "gradient:extent=ellipse"], input: "radial-gradient", expected: "ffffffffff5555ffffffffff" },
        { options: ["-define", "gradient:extent=ellipse", "+define", "gradient:extent"], input: "gradient", expected: vertical },
        { options: ["-define", "gradient:extent=minimum", "-define", "gradient:direction=south"], input: "gradient", expected: vertical },
        { options: ["-define", "gradient:extent=ellipse", "-define", "gradient:angle=180"], input: "gradient", expected: vertical },
        { options: ["-define", "gradient:extent=ellipse", "-define", "gradient:vector=0,0 0,2"], input: "gradient", expected: vertical },
        // The presence of the extent artifact selects the default diagonal, regardless of value.
        ...["maximum", "diagonal", "circle", "ELLIPSE", "unknown", ""].map(extent => ({
            options: ["-define", `gradient:extent=${extent}`], input: "gradient", expected: diagonal
        }))
    ])(`sync: $options $input`, async ({ options, input, expected }) => {
        const argv = ["-size", "4x3", ...options, `${input}:black-white`, "-depth", "8", "gray:-"];

        const files = new Map<string, Uint8Array>();

        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString("hex")).toBe(expected);
    });

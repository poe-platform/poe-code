import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference output.
const source = ["(", "xc:white", "-bordercolor", "black", "-border", "1x1", ")",
    "-size", "3x3", "xc:black", "xc:black", "xc:white", "gradient:black-white", "-combine"];
const separate = ["-channel", "Meta0", "-separate", "+channel"];
const cases = [
    { name: "trimmed fifth channel", operations: ["-trim", ...separate], format: "gray", expected: "80" },
    { name: "trimmed RGBA", operations: ["-trim"], format: "rgba", expected: "ff0000ff" },
    { name: "explicitly cropped fifth channel", operations: ["-crop", "1x1+1+1", ...separate], format: "gray", expected: "80" },
    { name: "original fifth channel", operations: separate, format: "gray", expected: "000000808080ffffff" },
];

    it.each(cases)(`sync: $name`, async ({ operations, format, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [...source, ...operations, "-depth", "8", `${format}:${"/out"}`];

        const result = runMagickCliSync(argv, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

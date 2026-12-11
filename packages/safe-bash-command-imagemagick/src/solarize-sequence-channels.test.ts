import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const red = ["(", "xc:#0a141e", "-channel", "Red", ")"];
const blue = ["(", "xc:#0a141e", "-channel", "Blue", ")"];

    // ImageMagick 7.1.2-35 Q16-HDRI, raw 8-bit RGB output.
    it.each([
        { name: "mixed masks", input: [...red, ...blue], operation: ["-solarize", "0"], expected: "f5141e0a14e1" },
        { name: "red alone", input: red, operation: ["-solarize", "0"], expected: "f5141e" },
        { name: "blue alone", input: blue, operation: ["-solarize", "0"], expected: "0a14e1" },
        { name: "no operation", input: [...red, ...blue], operation: [], expected: "0a141e0a141e" },
        { name: "reset masks", input: [...red, ...blue], operation: ["+channel", "-solarize", "0"], expected: "f5ebe1f5ebe1" },
        { name: "replace masks", input: [...red, ...blue], operation: ["-channel", "Green", "-solarize", "0"], expected: "0aeb1e0aeb1e" },
        { name: "default and explicit masks", input: ["(", "xc:#0a141e", ")", ...blue], operation: ["-solarize", "0"], expected: "f5ebe10a14e1" },
    ])(`sync: solarizes each image using its own channels ($name)`, async ({ input, operation, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = [...input, ...operation, "-depth", "8", "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

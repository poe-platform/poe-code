import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI on macOS arm64, repeated 11 times per case.
const cases = [
    { name: "region", mask: ["-region", "1x1+1+0"], expected: "ff000080ff000080ff000080" },
    { name: "write mask", mask: ["-write-mask", "xc:white"], expected: "ff000080ff000080ff000080" },
    { name: "read mask", mask: ["-read-mask", "xc:white"], expected: "ff000080ff000080ff000080" },
    { name: "no mask", mask: [], expected: "ff000080ff000080ff000080" },
];

    it.each(cases)(`sync: row chop with $name`, async ({ mask, expected }) => {
        const argv = ["-size", "3x2", "xc:#ff000080", ...mask, "-chop", "0x1+0+1",
            "+region", "+write-mask", "+read-mask", "-depth", "8", "-write", "rgba:/out",
            "-format", "%wx%h %g", "info:/geometry"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(result.stderr).toBe("");

        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(expected);
        expect(new TextDecoder().decode(files.get("/geometry")!)).toBe("3x1 3x1+0+0");
    });

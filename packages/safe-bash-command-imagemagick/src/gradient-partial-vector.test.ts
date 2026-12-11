import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { vector: "1,0", expected: "00003b76b10027629dd8144e89c4ff" },
        { vector: "1,0 4,2", expected: "00003b76b10027629dd8144e89c4ff" },
        { vector: "1 0 3", expected: "00004080bf004080bfff4080bfffff" },
        { vector: "1,0 3,2", expected: "00004080bf004080bfff4080bfffff" },
        { vector: "1,0 3,0 5", expected: "000080ffff000080ffff000080ffff" },
        { vector: "1,0 3,0", expected: "000080ffff000080ffff000080ffff" },
    ])(`draws the complete raster for vector=$vector (sync)`, async ({ vector, expected }) => {
        // ImageMagick 7.1.2-35 Q16-HDRI, 5x3 gray bytes in row order.

        const argv = ["-size", "5x3", "-define", `gradient:vector=${vector}`, "gradient:black-white", "-depth", "8", "gray:-"];

        {
            const files = new Map<string, Uint8Array>();
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
        }
    });

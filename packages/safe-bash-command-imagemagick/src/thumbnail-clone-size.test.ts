import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);

    it.each([
        { operation: [], sizes: [17] },
        { operation: ["-duplicate", "2"], sizes: [17, 0, 0] },
        { operation: ["+duplicate"], sizes: [17, 0] },
        { operation: ["+clone"], sizes: [17, 0] },
        { operation: ["-clone", "0,0"], sizes: [17, 0, 0] },
        { operation: ["(", "+clone", ")"], sizes: [17, 0] },
        { operation: ["(", "-clone", "0", ")"], sizes: [17, 0] },
        { operation: ["(", "+clone", "-thumbnail", "4x3", ")"], sizes: [17, 0] },
        { operation: ["-duplicate", "1", "in.ppm"], sizes: [17, 0, 17] }
    ])(`keeps the original thumbnail size and detaches clones after $operation (sync)`, async ({ operation, sizes }) => {

        const files = new Map([["in.ppm", input]]);
        const args = ["in.ppm", ...operation, "-thumbnail", "4x3", "-format", "%p:%[Thumb::Size]:%B;", "info:"];
        let stdout = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            stdout = result.stdout;
        }
        expect(stdout).toBe(sizes.map((size, index) => `${index}:${size}:17;`).join(""));
    });

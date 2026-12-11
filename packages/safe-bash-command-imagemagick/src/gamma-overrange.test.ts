import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { options: ["-evaluate", "Multiply", "3", "-gamma", "1", "-evaluate", "Divide", "3"], hex: "4080c080" },
        { options: ["-evaluate", "Multiply", "3", "-gamma", "2", "-evaluate", "Divide", "3"], hex: "4a688068" },
        { options: ["-gamma", "2"], hex: "80b5ddb5" },
        { options: ["-evaluate", "Multiply", "3", "+gamma", "2", "-evaluate", "Divide", "3"], hex: "30c1ffc1" },
        { options: ["-evaluate", "Multiply", "3", "-evaluate", "Divide", "3"], hex: "4080c080" },
    ])(`preserves native over-range gamma samples via sync: $options`, async ({ options, hex }) => {

        const sentinel = new TextEncoder().encode("KEEP");

        const files = new Map([["/out", sentinel]]);
        const args = ["xc:#4080c080", ...options, "-depth", "8", "rgba:/out"];
        {
            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
        }
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n3 1\n255\n"), Buffer.from("13385d82a7ccf1163b", "hex")]);

// ImageMagick 7.1.2-35 Q16-HDRI, raw gray8 output from identical PPM bytes.
const cases = [
    { operations: [], gray: "c0258a" },
    { operations: ["-evaluate", "add", "100%"], gray: "c0258a" },
    { operations: ["-evaluate", "multiply", "10"], gray: "c0258a" },
    { operations: ["-alpha", "disassociate"], gray: "c0258a" },
    { operations: ["-evaluate", "add", "100%", "-clamp"], gray: "ffffff" },
    { operations: ["-evaluate", "multiply", "10", "-clamp"], gray: "c943c9" },
    { operations: ["-alpha", "disassociate", "-clamp"], gray: "ffffff" }
];

    it.each(cases)(`sync: charcoal preserves working samples after $operations`, async ({ operations, gray }) => {
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", ...operations, "-charcoal", "1x1", "-depth", "8", "gray:/out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(gray);
    });

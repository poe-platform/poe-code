import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete 5x3 RGBA output from ImageMagick 7.1.2-35 Q16-HDRI.
const horizontal = "0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff800080ffff0000ff800080ff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff";
const vertical = "0000ffff0000ffff800080ff0000ffff0000ffff0000ffff0000ffffff0000ff0000ffff0000ffff0000ffff0000ffff800080ff0000ffff0000ffff";
const diagonal = "0000ffff3f00c0ff1e00e1ff0000ffff0000ffff0000ffff5000afffff0000ff5000afff0000ffff0000ffff0000ffff1e00e1ff3f00c0ff0000ffff";
const circular = "0000ffff4b00b4ff800080ff4b00b4ff0000ffff0000ffff800080ffff0000ff800080ff0000ffff0000ffff4b00b4ff800080ff4b00b4ff0000ffff";

    it.each([
        { defines: ["radii=2,1"], expected: horizontal },
        { defines: ["radii=2,1", "angle=0"], expected: horizontal },
        { defines: ["radii=2,1", "angle=90"], expected: vertical },
        { defines: ["radii=2,1", "angle=33"], expected: diagonal },
        { defines: ["radii=2,1", "angle=393"], expected: diagonal },
        { defines: ["radii=2,1", "angle=-33"], expected: "0000ffff0000ffff1e00e1ff3f00c0ff0000ffff0000ffff5000afffff0000ff5000afff0000ffff0000ffff3f00c0ff1e00e1ff0000ffff0000ffff" },
        { defines: ["radii=2,2", "angle=0"], expected: circular },
        { defines: ["radii=2,2", "angle=33"], expected: circular },
        { defines: ["radii=2,2", "angle=90"], expected: circular },
        { defines: ["extent=ellipse", "angle=33"], expected: diagonal },
        { defines: ["radii=2,1", "angle=33", "center=1,1"], expected: "3f00c0ff1e00e1ff0000ffff0000ffff0000ffff5000afffff0000ff5000afff0000ffff0000ffff0000ffff1e00e1ff3f00c0ff0000ffff0000ffff" },
        { defines: ["radii=2,1", "angle=33", "vector=0,0,4,2"], expected: diagonal },
        { defines: ["radii=2,1", "angle=33", "vector=1,1,3,1"], expected: "2300dcff9f0060ff4e00b1ff0000ffff0000ffff0000ffff0000ffff9f0060ff2300dcff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff" },
    ])(`sync: radial gradient $defines`, async ({ defines, expected }) => {
        const argv = ["-size", "5x3", ...defines.flatMap(value => ["-define", `gradient:${value}`]), "radial-gradient:red-blue", "-depth", "8", "rgba:-"];

        const files = new Map<string, Uint8Array>();
        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString("hex")).toBe(expected);
    });

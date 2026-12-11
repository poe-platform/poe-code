import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n7 5\n255\n"), Buffer.from(Array.from({ length: 105 }, (_, i) => (25 * i + 9) % 256))]);
const region = ["-region", "2x2+2+1"];
const shave = ["-shave", "1x1"];

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 output.

    it.each([
        { name: "moves the active region with shaved pixels", options: [...region, ...shave, "-negate", "+region"], expected: "533a21ff08efd6ff" },
        { name: "places a later region in shaved coordinates", options: [...shave, ...region, "-negate", "+region"], expected: "acc5defff71029ff" },
        { name: "clears the region after shaving", options: [...region, ...shave, "+region", "-negate"], expected: "533a21ff08efd6ff" },
        { name: "negates the shaved image without a region", options: [...shave, "-negate"], expected: "533a21ff08efd6ff" },
    ])(`$name (sync)`, async ({ options, expected }) => {
        const files = new Map([["/in.ppm", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", ...options, "-crop", "2x1+1+0", "+repage", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect({ ...result, stdout: result.stdout, stderr: result.stderr })
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

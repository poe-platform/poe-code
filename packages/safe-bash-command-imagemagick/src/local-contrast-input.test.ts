// Legacy convert defers leading operators; convert-option-order.test.ts covers that contract.

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = new Uint8Array(Buffer.concat([
    Buffer.from("P6\n3 2\n255\n"),
    Buffer.from("ff000000ff000000ff40a0209020a0101220", "hex")
]));

    it.each([
        { args: ["-local-contrast", "10x20", "/in.ppm"], empty: true },
        { args: ["/in.ppm", "(", "-local-contrast", "10x20", "/in.ppm", ")"], empty: true },
        { args: ["/in.ppm", "+delete", "-local-contrast", "10x20", "/in.ppm"], empty: true },
        { args: ["/in.ppm", "-local-contrast", "10x20"], empty: false },
        { args: ["/in.ppm", "/in.ppm", "-local-contrast", "10x20"], empty: false },
        { args: ["/in.ppm", "(", "/in.ppm", "-local-contrast", "10x20", ")"], empty: false }
    ])(`validates the current local-contrast image list via sync: $args`, async ({ args, empty }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.ppm", input], ["/out.ppm", keep]]);

        const argv = [...args, "/out.ppm"];

        const result = runMagickCliSync(argv, files);
        const output = files.get("/out.ppm");
        expect.soft(result.exitCode).toBe(empty ? 1 : 0);
        expect.soft(result.stdout).toBe("");
        if (empty) {
            expect.soft(result.stderr).toContain("no images found for operation '-local-contrast'");
            expect.soft(output).toEqual(keep);
        } else {
            expect.soft(result.stderr).toBe("");
            expect(output).not.toEqual(keep);
        }
    });

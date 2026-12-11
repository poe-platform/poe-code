import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI samples missing rows, but leaves missing columns unchanged.

for (const depth of [8, 16]) {
    it.each([
        { size: "1x2", middle: "1x1", method: "Edge", hex: "2244ee2244ee" },
        { size: "1x2", middle: "1x1", method: "White", hex: "2244ee22ffee" },
        { size: "1x2", middle: "1x1", method: "Black", hex: "2244ee2200ee" },
        { size: "2x1", middle: "1x1", method: "White", hex: "2244ee2222ee" },
        { size: "1x2", middle: "1x2", method: "White", hex: "2244ee2244ee" },
        { size: "2x2", middle: "1x1", method: "White", hex: "2244ee2222ee22ffee2222ee" },
    ])(`sync: combines $middle into $size using $method at depth ${depth}`, async ({ size, middle, method, hex }) => {
        const files = new Map([["/dest", Buffer.from("KEEP")]]);

        const argv = ["-size", size, "xc:#222", "-size", middle, "xc:#444", "-size", size, "xc:#eee",
            "-virtual-pixel", method, "-combine", "-depth", String(depth), "-endian", "MSB", "rgb:/dest"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/dest")!;
        const expected = Buffer.from(hex, "hex");
        expect(Buffer.from(output)).toEqual(depth === 8 ? expected : Buffer.from([...expected].flatMap(value => [value, value])));
    });
}

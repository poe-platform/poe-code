import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n7 5\n255\n"),
    Buffer.from(Array.from({ length: 105 }, (_, i) => (13 * i + 9) % 256))
]);

// Native ImageMagick 7.1.2-35 Q16-HDRI raw RGB output for both spellings.

for (const [option, size, hash] of [
    ["-wave", 189, "850ba917f6027ac518b08bb44b5823590c45b027ab1354e4acd717bb025eb771"],
    ["-swirl", 105, "9d0f00d388d9977a0b60b0b32bee447bef2c6d2357aed60e4f1b5dd53efa053a"],
    ["-implode", 105, "91eeb35375c5af1d011f0f3d26064b446a496040a7f809d84f27e266d684d317"]
] as const) {
    it.each(["2", "2:", "%[fx:2]:"])(`sync: ${option} %s matches native RGB bytes`, async geometry => {
        const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

        const argv = ["/in.ppm", option, geometry, "-depth", "8", "rgb:/out.raw"];

        const result = runConvertCliSync(argv, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out.raw")!;
        expect(output.byteLength).toBe(size);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
}

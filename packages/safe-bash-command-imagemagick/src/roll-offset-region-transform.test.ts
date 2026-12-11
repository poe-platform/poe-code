import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Full RGB8 rasters from ImageMagick 7.1.2-35 Q16-HDRI.
const input = Buffer.concat([Buffer.from("P6\n5 3\n255\n"), Buffer.from(Array.from({ length: 45 }, (_, i) => i * 5))]);
const cases: { operations: string[]; rgb: string; region?: string }[] = [
    { operations: ["-roll", "+0+0", "-flop", "+region"], rgb: "3c41462d32371e23282d32373c41464b50555a5f64696e73787d82878c91969ba0a5aaafb4b9bec3c8cdd2d7dc" },
    { operations: ["-roll", "+1+1", "-flop", "+region"], rgb: "3c41462d32371e23282d32373c41464b50555a5f64696e73787d82878c91969ba0a5aaafb4b9bec3c8cdd2d7dc" },
    { operations: ["-roll", "+0+0", "-flip", "+region"], rgb: "969ba0a5aaaf1e23282d32373c41464b50555a5f64696e73787d82878c91969ba0a5aaafb4b9bec3c8cdd2d7dc" },
    { operations: ["-roll", "+0+0", "-rotate", "90", "+region"], rgb: "969ba04b50551e23282d32373c41464b50555a5f64696e73787d82878c91969ba0a5aaafb4b9bec3c8cdd2d7dc" },
    { operations: ["-roll", "+0+0", "+region"], rgb: "00050a0f14191e23282d32373c41464b50555a5f64696e73787d82878c91969ba0a5aaafb4b9bec3c8cdd2d7dc" },
    { operations: ["-flop", "+region"], rgb: "3c41462d32371e23280f141900050a878c91787d82696e735a5f644b5055d2d7dcc3c8cdb4b9bea5aaaf969ba0" },
    { operations: ["-roll", "+0+0", "-flop", "+region"], rgb: "3c41460f14191e23282d32373c41464b50555a5f64696e73787d82878c91969ba0a5aaafb4b9bec3c8cdd2d7dc", region: "1x1+0+0" },
];

    it.each(cases)(`preserves the region after roll in sync: $operations`, async ({ operations, rgb, region = "1x1+1+0" }) => {
        const files = new Map<string, Uint8Array>([["/input.ppm", input]]);

        const args = ["/input.ppm", "-region", region, ...operations, "-depth", "8", "rgb:/output.rgb"];

        const result = runConvertCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result).toMatchObject({ exitCode: 0 });
        const output = files.get("/output.rgb")!;
        expect(Buffer.from(output).toString("hex")).toBe(rgb);
    });

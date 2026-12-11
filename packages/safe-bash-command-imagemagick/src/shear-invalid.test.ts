import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

    it.each(["20x10junk", "not-angle", "x20", "", "20junkx10", "20xNaN", "20xInfinity", "20e", "20.5.5x10"])(
        `sync: rejects malformed shear %j without replacing output`, async geometry => {
            const source = await sharp({ create: { width: 7, height: 5, channels: 4, background: "red" } }).png().toBuffer();
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/in.png", source], ["/out.png", keep]]);

            const args = ["/in.png", "-shear", geometry, "PNG32:/out.png"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("invalid argument for option '-shear'");
            expect(files.get("/out.png")).toEqual(keep);
        }
    );

it.each(["0x20", "0X20", "+0x2e1", "0.0x20.0", "0x20%"])(
    "accepts valid shear %s with an explicit zero first angle", async geometry => {
        const source = await sharp({ create: { width: 7, height: 5, channels: 4, background: "red" } }).png().toBuffer();
        const files = new Map([["/in.png", source]]);
        const result = await runConvertCli(["/in.png", "-background", "white", "-shear", geometry, "PNG32:/out.png"], files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([7, 8]);
    }
);

import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const existing of [false, true]) {
        it.each(["1/2", "1,2", "+1,/2", "+1,garbage", "2x1oops", "garbage", "2x1+1junk", ""])(`rejects invalid splice %s without writing, sync, existing=${existing}`, async geometry => {
            const original = Uint8Array.of(1, 2, 3);
            const files = new Map<string, Uint8Array>();

            if (existing) {
                files.set("out.png", original);

            }
            const args = ["-size", "5x4", "xc:#204060", "-background", "red", "-splice", geometry, "out.png"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(
                geometry === "1/2" || geometry === "1,2" || geometry === "+1,/2" ? "invalid geometry" : "invalid argument for option '-splice'");
            const output = files.get("out.png");
            expect(output).toEqual(existing ? original : undefined);
        });
    }

    it.each([
        { geometry: "1.5x2.5+1+1", size: "5x4", dimensions: [7, 7] },
        { geometry: "1:2", size: "4x3", dimensions: [6, 6] },
        { geometry: "2x1/2", size: "4x3", dimensions: [8, 6] },
        { geometry: "2x1,2", size: "4x3", dimensions: [6, 4] },
    ])(`accepts valid splice $geometry, sync`, async ({ geometry, size, dimensions }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", size, "xc:#204060", "-background", "red", "-splice", geometry, "out.png"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual(dimensions);
    });

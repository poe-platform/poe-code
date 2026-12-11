import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["bogus", "80junk", "", "80,60,junk", "e", "1e"])(`rejects malformed modulation %j without replacing output via sync`, async value => {
        const input = encodeImage({ width: 1, height: 1, density: 72, data: Uint8Array.of(25, 100, 220, 255), channels: 3, hasAlpha: false, space: "srgb", depth: "uchar", format: "png" }, { format: "png" }).data;
        const original = encodeImage({ width: 1, height: 1, density: 72, data: Uint8Array.of(255, 0, 0, 255), channels: 3, hasAlpha: false, space: "srgb", depth: "uchar", format: "png" }, { format: "png" }).data;
        const files = new Map([["in.png", input], ["out.png", original]]);

        const args = ["in.png", "-modulate", value, "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("-modulate");
        expect(files.get("out.png")).toEqual(original);
    });
    // ImageMagick 7.1.2 Q16-HDRI reference pixels for geometry forms.
    it.each([
        ["80,60,120", [71, 51, 145]],
        ["80x60+120", [71, 51, 145]],
        ["80%,60%,120%", [71, 51, 145]],
        ["80/60/120", [71, 51, 145]],
        ["8e1,6e1,1.2e2", [71, 51, 145]],
        ["80!", [20, 80, 176]],
        [",60,120", [89, 64, 181]],
        ["80,,120", [54, 20, 176]],
        ["80x", [20, 80, 176]],
    ] as const)(`accepts native modulation geometry %s via sync`, async (value, rgb) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:#1964dc", "-modulate", value, "-depth", "8", "rgba:out.rgba"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.rgba")!;
        expect([...output]).toEqual([...rgb, 255]);
    });

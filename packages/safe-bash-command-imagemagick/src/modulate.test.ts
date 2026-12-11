import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-31: magick -size 1x1 xc:COLOR
// -modulate VALUE -depth 8 rgba:-. Alpha must remain unchanged.
const values = ["50", "150", "100,50", "100,150", "100,100,50", "100,100,150", "100,100,300"];
const samples = [
    { color: "#ff0000", alpha: 255, rgb: [[128,0,0], [255,128,128], [191,64,64], [255,0,0], [128,0,255], [128,255,0], [255,0,0]] },
    { color: "#0000ff", alpha: 255, rgb: [[0,0,128], [128,128,255], [64,64,191], [0,0,255], [0,255,128], [255,0,128], [0,0,255]] },
    { color: "#80402080", alpha: 128, rgb: [[64,32,16], [192,96,48], [104,72,56], [152,56,8], [112,32,128], [48,128,32], [128,64,32]] },
];

    for (const { color, alpha, rgb } of samples) {
        it.each(values)(`matches native modulation of ${color} by %s via sync`, async value => {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", "1x1", `xc:${color}`, "-modulate", value, "out.png"];
            const result = runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0 });
            const output = files.get("out.png")!;
            expect([...decodeImage(output).data]).toEqual([...rgb[values.indexOf(value)]!, alpha]);
        });
    }

    // Native ImageMagick 7.1.2 Q16-HDRI RGBA bytes for xc:#1964dc.
    it.each([
        ["80,60,120", [71, 51, 145]],
        ["80x60+120", [71, 51, 145]],
        ["80%,60%,120%", [71, 51, 145]],
        ["80%", [20, 80, 176]],
        ["80x60", [51, 87, 145]],
        ["80x60%", [51, 87, 145]],
        ["80x60+0", [145, 109, 51]],
        ["80x60-120", [51, 143, 145]],
    ] as const)(`parses native modulation %s via sync`, async (value, rgb) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:#1964dc", "-modulate", value, "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual([...rgb, 255]);
    });

    // ImageMagick 7.1.2-35 Q16-HDRI: omitted hue defaults to 100; explicit zero rotates it.
    it.each([
        ["120,75,", "5f95ce80"],
        ["120x75+", "5f95ce80"],
        ["120,,", "4d95e080"],
        ["120,75", "5f95ce80"],
        ["120,75,100", "5f95ce80"],
        ["120,75,0", "ce985f80"],
    ] as const)(`defaults omitted modulation hue in %s via sync`, async (value, expected) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/dest", original]]);

        const args = ["xc:#257bd680", "-modulate", value, "-depth", "8", "rgba:/dest"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/dest")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

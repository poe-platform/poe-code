import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: two connected gray pixels, red, isolated gray.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAYAAAD5PA/NAAAAE0lEQVR4nGNw8Ej4D8L/GRjANAA91Qe0ftVsfAAAAABJRU5ErkJggg==", "base64");
const pixels = [64, 72, 96, 255, 64, 72, 96, 255, 255, 0, 0, 255, 64, 72, 96, 255];

    it.each([
        { seed: "+%[fx:w-1]+0", target: "#404860", painted: [3] },
        { seed: "+3+0", target: "#404860", painted: [3] },
        { seed: "+0+0", target: "%[pixel:p{0,0}]", painted: [0, 1] },
        { seed: "+0+0", target: "%[pixel:p{2,0}]", painted: [] },
        { seed: "%[option:seed]", target: "%[target]", painted: [3] },
        { seed: "+%[fx:w-1]+0", target: "%[pixel:p{0,0}]", painted: [3] },
        { seed: "+0+0", target: "%[bad-target]", painted: [] },
        { seed: "%[bad-seed]", target: "red", painted: undefined },
        { seed: "+0+0", target: "%[pixel:p{2,0}]", painted: [0, 1], option: "+floodfill" }
    ])(`sync expands floodfill seed $seed and target $target`, async ({ seed, target, painted, option = "-floodfill" }) => {
        const keep = Buffer.from("KEEP");
        const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.png", keep]]);

        const options = ["-set", "option:seed", "+3+0", "-set", "target", "#404860", "-set", "bad-target", "invalid-color", "-set", "bad-seed", "invalid-geometry", "-fill", "lime", option, seed, target];
        const argv = ["/in.png", ...options, "/out.png"];

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(painted ? 0 : 1);
        if (target === "%[bad-target]") expect(typeof result.stderr === "string" ? result.stderr : stderr).toContain("unrecognized color `invalid-color'");
        const output = files.get("/out.png")!;
        if (painted) expect([...decodeImage(output).data]).toEqual([0, 1, 2, 3].flatMap(i => painted.includes(i) ? [0, 255, 0, 255] : pixels.slice(i * 4, i * 4 + 4)));
        else expect([...output]).toEqual([...(keep)]);
    });

    it(`sync expands floodfill arguments separately for each image`, async () => {
        const files = new Map<string, Uint8Array>([["/in.png", input]]);

        const argv = ["/in.png", "-size", "2x1", "xc:red", "-fill", "lime", "-floodfill", "+%[fx:w-1]+0", "%[pixel:p{0,0}]", "+append", "/out.png"];
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual([...pixels.slice(0, 12), ...[0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]]);
    });

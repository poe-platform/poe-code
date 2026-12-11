import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { runCompareCliSync } from "./index.js";

// ImageMagick 7.1.2-35: these 24x16 PPM inputs report RMSE 16011.7 (0.244323).
const inputs = [false, true].map(changed => Buffer.concat([
    Buffer.from("P6\n24 16\n255\n"),
    Uint8Array.from({ length: 24 * 16 * 3 }, (_, index) => {
        const x = Math.floor(index / 3) % 24, y = Math.floor(index / 72);
        return x * 13 + y * 29 + (index % 3) * 83 + (changed && (x + y) % 4 === 0 ? 97 : 0);
    })
]));

    it(`honors JPEG sampling without changing compare metrics, sync`, async () => {
        const files = new Map([["a.ppm", inputs[0]!], ["b.ppm", inputs[1]!]]);

        const run = async (argv: string[]) => {
            return runCompareCliSync(argv, files);
        };
        for (const [options, sampling, quality] of [
            [[], "1x1,1x1,1x1", 92],
            [["-sampling-factor", "4:2:0"], "2x2,1x1,1x1", 92],
            [["-sampling-factor", "4:4:4"], "1x1,1x1,1x1", 92],
            [["-quality", "30", "-sampling-factor", "4:4:4"], "1x1,1x1,1x1", 30],
            [["-sampling-factor", "4:2:0", "-quality", "95"], "2x2,1x1,1x1", 95],
            [["-sampling-factor", "2x1,1x1,1x1"], "2x1,1x1,1x1", 92],
            [["-sampling-factor", "4:2:0", "+sampling-factor"], "1x1,1x1,1x1", 92],
            [["-quality", "30", "-sampling-factor", "4:4:4", "+sampling-factor"], "2x2,1x1,1x1", 30]
        ] as const) {
            for (const output of ["diff.jpg", "jpeg:-"]) {
                files.set("diff.jpg", Buffer.from("KEEP"));
                const result = await run(["-metric", "RMSE", ...options, "a.ppm", "b.ppm", output]);
                expect(result.exitCode, result.stderr).toBe(1);
                expect(result.stderr.trim()).toBe("16011.7 (0.244323)");
                const bytes = output === "jpeg:-" ? result.stdoutBytes! : files.get("diff.jpg")!;
                expect(readImageMetadata(bytes)).toMatchObject({ width: 24, height: 16, quality, jpegSamplingFactor: sampling });
                expect(decodeImage(bytes).data).toHaveLength(24 * 16 * 4);
            }
        }
        expect(await run(["-sampling-factor"])).toMatchObject({ exitCode: 2, stderr: "compare: missing an argument for option '-sampling-factor'\n" });
        for (const [name, bytes] of [["a.ppm", inputs[0]!], ["b.ppm", inputs[1]!]] as const) {
            expect([...(files.get(name)!) ]).toEqual([...bytes]);
        }
    });

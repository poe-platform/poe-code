import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: identical colors encoded as 8- and 16-bit PPM.
const rgb = [32, 80, 180, 144, 30, 45, 200, 210, 25, 32, 80, 180];
const cases = [
    { operators: ["-equalize"], depth: "16", expected: "0000bfffbfffbfff00000000ffffffff00000000bfffbfff" },
    { operators: ["-channel", "R", "-equalize", "+channel"], depth: "16", expected: "80005050b4b4bfff1e1e2d2dffffd2d2191980005050b4b4" },
    { operators: ["-equalize"], depth: "8", expected: "00bfbfbf0000ffff0000bfbf" },
    { operators: [], depth: "16", expected: "20205050b4b490901e1e2d2dc8c8d2d2191920205050b4b4" },
];

for (const sourceDepth of [8, 16]) {

        it.each(cases)(`preserves equalized RGB precision from ${sourceDepth}-bit input via sync: $operators, depth=$depth`, async ({ operators, depth, expected }) => {
            const input = Buffer.concat([
                Buffer.from(`P6\n4 1\n${sourceDepth === 8 ? 255 : 65535}\n`),
                Buffer.from(sourceDepth === 8 ? rgb : rgb.flatMap(value => [value, value])),
            ]);
            const args = ["/input.ppm", ...operators, "-depth", depth, "-endian", "MSB", "rgb:-"];
            const stdout: Uint8Array[] = [];

            {
                const files = new Map([["/input.ppm", input]]);
                const result = runConvertCliSync([...args.slice(0, -1), "rgb:/out.rgb"], files);
                expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
                stdout.push(files.get("/out.rgb")!);
            }
            expect(Buffer.concat(stdout).toString("hex")).toBe(expected);
        });

}

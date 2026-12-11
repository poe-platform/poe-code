import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: decoded RGBA hashes, without intermediate encoding.
const cases = [
    {
        name: "RGB",
        input: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAGElEQVR4nGNkYGBQtHbGREyi3JpYET0kABiDD81mogaEAAAAAElFTkSuQmCC",
        hashes: ["0878e7ef50bb9c1fe48e2882db73b0802ed4d5e65e633a101d71bd0b65bd97b7", "39dc8e035c9681050f9359212470dd3227b6cd43c0c290792d44003684ff96bc"],
    },
    {
        name: "RGBA",
        input: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAYAAAD+Bd/7AAAAHElEQVR4nGNkYGBgULR2dseFmUS5NYXx4cGgAAANORS26MpKWAAAAABJRU5ErkJggg==",
        hashes: ["5e2a97aa97d61efd0690cc4e7a7e04c509f6e8274bbcf2828b2d2d5018c06cba", "561986131c9ce6cf54271f7619fc87f0b62752f0f7c841ce58052bda56320788"],
    },
];

    for (const count of [1, 2]) {
        it.each(cases)(`sync: ${count} range thresholds preserve $name precision`, async ({ name, input, hashes }) => {
            const files = new Map<string, Uint8Array>([
                ["/in.png", Buffer.from(input, "base64")],
                ["/out.png", new TextEncoder().encode("KEEP")],
            ]);

            const argv = ["/in.png", ...Array.from({ length: count }, () => ["-range-threshold", "10,30,60,90%"]).flat(), "PNG32:/out.png"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const bytes = files.get("/out.png")!;
            const output = decodeImage(bytes);
            expect([output.width, output.height]).toEqual([8, 6]);
            expect(createHash("sha256").update(output.data).digest("hex")).toBe(hashes[count - 1]);
            if (count === 2) expect([...output.data.slice(12, 16)]).toEqual([17, 17, 17, name === "RGB" ? 255 : 17]);
        });
    }

import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./threshold-storage-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: pixel-identical indexed/direct PNGs and full
// native RGBA output before and after red-channel solarize at 40%.

    for (const input of ["indexed", "direct"] as const) {
        it.each(fixtures.cases)(`sync: ${input} storage and pixels after $operation`, async fixture => {
            const source = Buffer.from(fixtures.inputs[input], "base64");
            const files = new Map<string, Uint8Array>([["/in.png", source]]);

            const args = ["/in.png", ...fixture.operation, "-write", "PNG32:/before.png",
                "-channel", "R", "-solarize", "40%", "-write", "PNG32:/after.png", "-format", "%r", "info:"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect((result.stderr)).toBe("");
            const before = files.get("/before.png")!;
            const after = files.get("/after.png")!;
            expect([...decodeImage(before).data]).toEqual([...Buffer.from(fixture.before, "base64")]);
            expect([...decodeImage(after).data]).toEqual([...Buffer.from(fixture[input], "base64")]);
            const storage = input === "indexed" && fixture.operation.length === 0 ? "PseudoClass" : "DirectClass";
            expect((result.stdout)).toContain(storage);
        });
    }

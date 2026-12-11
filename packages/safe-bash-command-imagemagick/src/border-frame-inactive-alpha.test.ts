import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operation of ["-border", "-frame"]) {
        it.each(["8", "16"])(`${operation} treats disabled alpha as opaque (sync, depth %s)`, async depth => {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", "1x1", "xc:#ff000000", "-alpha", "off", "-bordercolor", "blue", "-mattecolor", "blue",
                operation, "1", "-depth", depth, "rgba:/out"];
            const result = runMagickCliSync(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = files.get("/out")!;
            const expected = Array.from({ length: 9 }, (_, pixel) => pixel === 4 ? [255, 0, 0, 255] : [0, 0, 255, 255]).flat();
            expect(Array.from(output)).toEqual(depth === "16" ? expected.flatMap(sample => [sample, sample]) : expected);
        });
    }

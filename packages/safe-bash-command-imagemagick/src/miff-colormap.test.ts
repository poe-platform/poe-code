import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Four-bit PNG with duplicate reds and unused entries, in the original file order.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAADBAMAAABG2rP1AAAAMFBMVEX/AAAA/wAAAP//AABkMhQAZJb///8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC7dSOKAAAAEUlEQVR4nGNwZGUwD2dQdgQABSoBOc0JSuMAAAAASUVORK5CYII=", "base64");
const indices = [4, 1, 0, 5, 3, 7, 5, 7, 2, 3, 4, 1];

    it(`preserves the indexed PNG colormap and indices in saved MIFF (sync)`, async () => {
        const files = new Map<string, Uint8Array>([["/pal.png", png]]);

        const args = ["/pal.png", "/out.miff"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = Buffer.from(files.get("/out.miff")!);
        const offset = output.indexOf(Buffer.from([58, 26])) + 2;
        expect(output.subarray(0, offset).toString()).toContain("class=PseudoClass colors=16");
        expect(output.subarray(offset, offset + 48)).toEqual(png.subarray(41, 89));
        expect([...output.subarray(offset + 48)]).toEqual(indices);

    });

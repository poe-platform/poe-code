import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7 Q16-HDRI, with MAGICK_THREAD_LIMIT=1.

    it.each([
        { box: "3x", hex: "000000000000000000000000000000" },
        { box: "3X", hex: "000000000000000000000000000000" },
        { box: "3x0", hex: "000000000000000000000000000000" },
        { box: "3x1", hex: "004080000000000000000000000000" },
        { box: "3", hex: "004080000000408000000040800000" },
        { box: "3x+0+0", hex: "004080000000408000000040800000" }
    ])(`matches gradient bounding-box=$box height (sync)`, async ({ box, hex }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "5x3", "-define", "gradient:direction=East", "-define", `gradient:bounding-box=${box}`, "gradient:black-white", "-depth", "8", "gray:-"];
        let bytes: Uint8Array;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = result.stdoutBytes!;
        }
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });

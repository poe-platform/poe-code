import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7 Q16-HDRI, with MAGICK_THREAD_LIMIT=1.

    it.each([
        { define: "direction=West", hex: "ffaa5555ffaa5500ffaa5500" },
        { define: "direction=NorthWest", hex: "ffc4894ed89d6227b1763b3b" },
        { define: "angle=22.5", hex: "9dbedeff4f6f90b000004162" },
        { define: "vector=3,0 0,0", hex: "ffaa5555ffaa5500ffaa5500" },
        { define: "direction=East", hex: "0055aaff0055aaff0055aaff" },
        { define: "angle=45", hex: "6699ccff336699cc00336699" }
    ])(`matches gradient:$define start pixel (sync)`, async ({ define, hex }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "4x3", "-define", `gradient:${define}`, "gradient:black-white", "-depth", "8", "gray:-"];
        let bytes: Uint8Array;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = result.stdoutBytes!;
        }
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });

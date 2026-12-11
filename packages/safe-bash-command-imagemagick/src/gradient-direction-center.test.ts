import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        "direction=Center",
        "direction=center",
        "direction=SouthEast",
        "direction=None",
        "direction=none",
        "direction=Forget",
        "direction=forget",
        "direction=Undefined",
        "direction=undefined",
        "vector=0,0 4,2",
        undefined,
    ])(`draws the native gradient in sync: %s`, async (define) => {
        // ImageMagick 7.1.2-35 Q16-HDRI, 5x3 gray bytes in row order.
        const expected = define === undefined ? "00000000008080808080ffffffffff" : "00336699cc1a4d80b3e6336699ccff";

        const argv = ["-size", "5x3", ...(define === undefined ? [] : ["-define", `gradient:${define}`]), "gradient:black-white", "-depth", "8", "gray:-"];

        {
            const files = new Map<string, Uint8Array>();
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
        }
    });

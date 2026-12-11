import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { expression: "0", expected: "202020c0" },
        { expression: "cyan", expected: "202020c0" },
        { expression: "gray", expected: "202020c0" },
        { expression: "r", expected: "202020c0" },
        { expression: "1", expected: "404040c0" },
        { expression: "magenta", expected: "404040c0" },
        { expression: "2", expected: "808080c0" },
        { expression: "yellow", expected: "808080c0" },
        { expression: "4", expected: "c0c0c0c0" },
        { expression: "o", expected: "c0c0c0c0" },
        { expression: " C ", expected: "202020c0" },
        { expression: "Y,M,C", expected: "804020c0" },
        { expression: "0;1;2", expected: "202020c0404040c0808080c0" },
    ])(`selects channel aliases in sync: $expression`, async ({ expression, expected }) => {
        // ImageMagick 7.1.2-35 Q16-HDRI: bare selections retain source alpha.

        const argv = ["xc:#204080c0", "-channel-fx", expression, "-depth", "8", "rgba:-"];

        {
            const files = new Map<string, Uint8Array>();
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
        }
    });

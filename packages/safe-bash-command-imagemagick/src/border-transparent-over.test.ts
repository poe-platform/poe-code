import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI clears hidden RGB only in the composited interior.

    for (const depth of [8, 16]) {
        it.each([
            { name: "Over with alpha disabled", compose: "Over", border: "1x0", alphaOff: true, expected: "2698ba0000002698ba" },
            { name: "Over with alpha retained", compose: "Over", border: "1x0", alphaOff: false, expected: "2698ba00000000002698ba00" },
            { name: "Over with zero border", compose: "Over", border: "0", alphaOff: false, expected: "00000000" },
            { name: "SrcOver alias", compose: "SrcOver", border: "1x0", alphaOff: true, expected: "2698ba0000002698ba" },
            { name: "Src preserves hidden source RGB", compose: "Src", border: "1x0", alphaOff: true, expected: "2698babe6a302698ba" },
            { name: "standalone Over composite", compose: "Over", border: undefined, alphaOff: false, expected: "00000000" },
        ])(`sync: $name (depth=${depth})`, async ({ compose, border, alphaOff, expected }) => {
            const argv = [...(border === undefined ? ["xc:#2698ba00"] : []), "xc:#be6a3000",
                "-bordercolor", "#2698ba00", "-compose", compose,
                ...(border === undefined ? ["-composite"] : ["-border", border]),
                ...(alphaOff ? ["-alpha", "off"] : []), "-depth", String(depth), `${alphaOff ? "rgb" : "rgba"}:-`];

            const files = new Map<string, Uint8Array>();
            let bytes: Buffer;
            {
                const result = runMagickCliSync(argv, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
            }
            const samples = [...Buffer.from(expected, "hex")];
            expect([...bytes]).toEqual(depth === 16 ? samples.flatMap(value => [value, value]) : samples);
        });
    }

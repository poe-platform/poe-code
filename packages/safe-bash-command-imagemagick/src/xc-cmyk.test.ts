import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

    it.each([
        ["xc:cmyk(1,0,0,1)", "CMYK 0.00392157 0.00392157"],
        ["xc:cmyk(25,25,25,10)", "CMYK 0.0980392 0.0392157"],
        ["xc:cmyk(10%,10%,10%,4%)", "CMYK 0.1 0.04"],
        ["canvas:cmyk(25,25,25,10)", "CMYK 0.0980392 0.0392157"],
        ["xc:#4080c0", "sRGB 0.25098 0.25098"],
        ["ink.pam", "CMYK 0.0980392 0.0392157"],
    ])(`sync: preserves the input color model of %s`, async (input, expected) => {
        const header = new TextEncoder().encode("P7\nWIDTH 4\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE CMYK\nENDHDR\n");
        const files = new Map([
            ["ink.pam", Uint8Array.from([...header, 25, 25, 25, 10, 200, 31, 0, 150, 60, 128, 220, 201, 20, 80, 10, 255])],
            ["out", new TextEncoder().encode("KEEP")],
        ]);

        const argumentValues = createCommandArguments([input, "-format", "%[colorspace] %[fx:u.r] %[fx:u.k]", "info:out"]);

        const result = runMagickCliSync(argumentValues.args, files);
        expect({ ...result, stderr: result.stderr }).toMatchObject({ exitCode: 0, stderr: "" });
        expect(new TextDecoder().decode(files.get("out")!)).toBe(expected);
    });

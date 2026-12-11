import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: background/source/background bytes.

    it.each([
        { alpha: "Off", background: "#20402040", extract: false, expected: "204020404080c0ff20402040" },
        { alpha: "Off", background: "none", extract: false, expected: "000000004080c0ff00000000" },
        { alpha: "Off", background: "#20402040", extract: true, expected: "40ff40" },
        { alpha: "On", background: "#20402040", extract: false, expected: "204020404080c08020402040" },
        { alpha: "Off", background: "white", extract: false, expected: "ffffffff4080c0ffffffffff" }
    ])(`sync: wave alpha $alpha, background $background, extract $extract`, async ({ alpha, background, extract, expected }) => {
        const argv = ["xc:#4080c080", "-alpha", alpha, "-background", background,
            "-interpolate", "Nearest", "-wave", "1x4", ...(extract ? ["-alpha", "extract"] : []),
            "-depth", "8", extract ? "gray:-" : "rgba:-"];

        const files = new Map<string, Uint8Array>();
        const chunks: Uint8Array[] = [];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

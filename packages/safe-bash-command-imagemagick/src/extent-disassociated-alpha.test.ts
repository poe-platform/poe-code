import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference pixels and channel metadata.

    it.each([
        { alpha: "Disassociate", geometry: "2x1", white: true, activate: true, hex: "ffdfbf00ffffff00" },
        { alpha: "Disassociate", geometry: "3x2", activate: true, hex: "ffdfbf00" + "ffffff00".repeat(5) },
        { alpha: "Disassociate", geometry: "2x1", white: true, hex: "ffdfbfffffffffff" },
        { alpha: "Disassociate", geometry: "3x2", text: "srgb  3.0" },
        { alpha: "On", geometry: "2x1", white: true, activate: true, hex: "cfb7abffffffffff" },
    ])(`sync: extent $geometry after $alpha, activate=$activate, channels=$text`, async testCase => {
        const argv = ["xc:#80402060", "-alpha", testCase.alpha,
            ...(testCase.white ? ["-background", "white", "-bordercolor", "white"] : []),
            "-extent", testCase.geometry, ...(testCase.activate ? ["-alpha", "Activate"] : []),
            ...(testCase.text ? ["-format", "%[channels]", "info:out"] : ["-depth", "8", "rgba:out"])];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        if ("text" in testCase) expect(new TextDecoder().decode(output)).toBe(testCase.text);
        else expect(Buffer.from(output).toString("hex")).toBe(testCase.hex);
    });

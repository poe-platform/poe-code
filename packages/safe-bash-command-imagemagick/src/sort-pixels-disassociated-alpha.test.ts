import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results, including retained-alpha controls.

    it.each([
        { colors: ["80402060"], alpha: "Disassociate", operations: ["-sort-pixels", "-channel", "A", "-separate", "+channel"], coder: "gray", hex: "00" },
        { alpha: "Disassociate", operations: ["-sort-pixels"], format: "%r|%[channels]|%wx%h", text: "DirectClass sRGB |srgb  3.0|3x1" },
        { alpha: "Disassociate", operations: ["-sort-pixels", "-alpha", "Activate"], coder: "rgba", hex: "03080d0010204000ffffff00" },
        ...["Disassociate", "Discrete", "On"].map(alpha => ({
            colors: ["80402060"], alpha, operations: [...alpha === "Disassociate" ? [] : ["-sort-pixels"], "-channel", "A", "-separate", "+channel"], coder: "gray", hex: "60"
        })),
    ])(`sync: sort pixels after $alpha with $operations and $format $coder`, async testCase => {
        const colors = "colors" in testCase ? testCase.colors : ["ffeedd80", "01030560", "102040ff"];
        const argv = [...colors.map(color => `xc:#${color}`), "+append", "-alpha", testCase.alpha,
            ...testCase.operations, ...("text" in testCase ? ["-format", testCase.format!, "info:out"]
                : ["-depth", "8", "-endian", "MSB", `${testCase.coder}:out`])];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        if ("text" in testCase) expect(new TextDecoder().decode(output)).toBe(testCase.text);
        else expect(Buffer.from(output).toString("hex")).toBe(testCase.hex);
    });

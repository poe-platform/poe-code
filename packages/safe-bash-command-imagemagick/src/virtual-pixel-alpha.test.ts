import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { name: "transparent channels", operations: ["-virtual-pixel", "transparent", "-format", "%wx%h %g %[channels]", "info:out"], expected: "1x1 1x1+0+0 srgba 4.0", text: true },
        { name: "transparent negate", operations: ["-virtual-pixel", "transparent", "-negate"], expected: "00ffff00" },
        { name: "transparent background negate", operations: ["-background", "none", "-virtual-pixel", "background", "-negate"], expected: "00ffff00" },
        { name: "transparent splice", operations: ["-background", "blue", "-virtual-pixel", "transparent", "-splice", "1x0+2+0"], expected: "ff0000ff00000000" },
        { name: "black control", operations: ["-background", "none", "-virtual-pixel", "black", "-negate"], expected: "00ffffff" },
        { name: "opaque background control", operations: ["-background", "blue", "-virtual-pixel", "background", "-negate"], expected: "00ffffff" },
        { name: "edge splice control", operations: ["-background", "blue", "-virtual-pixel", "edge", "-splice", "1x0+2+0"], expected: "ff0000ffff0000ff" },
        { name: "background captured before later change", operations: ["-background", "none", "-virtual-pixel", "background", "-background", "blue", "-negate"], expected: "00ffff00" },
        { name: "reset preserves alpha", operations: ["-virtual-pixel", "transparent", "+virtual-pixel", "-negate"], expected: "00ffff00" },
    ])(`sets virtual pixel alpha: $name, sync`, async ({ operations, expected, text }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:red", ...operations, ...(text ? [] : ["-depth", "8", "rgba:out"])];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(text ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
    });

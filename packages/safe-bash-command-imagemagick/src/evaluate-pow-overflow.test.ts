import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI stores evaluated samples as float32 quanta.

    it.each([
        { exponent: "200", info: true, expected: "inf" },
        { exponent: "200", info: false, expected: "ff" },
        { exponent: "20", info: false, expected: "44" },
    ])(`sync: Pow $exponent overflow (info=$info)`, async ({ exponent, info, expected }) => {

        const files = new Map<string, Uint8Array>();
        const args = ["xc:white", "-evaluate", "add", "100%", "-evaluate", "Pow", exponent,
            ...(info ? ["-format", "%[fx:r]", "info:"]
                : ["-evaluate", "Pow", "0.005", "-evaluate", "multiply", "0.25", "-depth", "8", "gray:/out.raw"])];
        let stdout = "", stderr = "";
        const result = runConvertCliSync(args, files);
        if (typeof result.stdout === "string") stdout = result.stdout;
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toBe(info ? expected : "");
        if (!info) {
            const bytes = files.get("/out.raw")!;
            expect(Buffer.from(bytes).toString("hex")).toBe(expected);
        }
    });

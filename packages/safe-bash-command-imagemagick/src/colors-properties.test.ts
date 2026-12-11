import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { settings: ["-set", "option:n", "2"], value: "%[option:n]", after: [], valid: true },
        { settings: ["-set", "option:n", "2"], value: "2", after: [], valid: true },
        { settings: ["-set", "option:n", "2"], value: "%[option:n]", after: ["+remap"], valid: true },
        { settings: [], value: "bad", after: [], valid: false },
        { settings: ["-set", "option:n", "bad"], value: "%[option:n]", after: [], valid: false },
        { settings: ["-set", "option:n", "2"], value: "%[option:n]", after: ["-set", "option:n", "5"], valid: true }
    ])(`sync resolves -colors $value with $settings before $after`, async ({ settings, value, after, valid }) => {
        const keep = Buffer.from("KEEP"), files = new Map<string, Uint8Array>([["/out", keep]]);

        const destination = "/out";
        const args = ["xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append",
            ...settings, "+dither", "-colors", value, ...after,
            ...(valid ? ["-depth", "8", `rgba:${destination}`] : ["-format", "%r|%k", `info:${destination}`])];
        let stderr = "";
        const result = runConvertCliSync(args, files);
        stderr += result.stderr;
        expect(result.exitCode, stderr).toBe(valid ? 0 : 1);
        const output = files.get("/out")!;
        // ImageMagick 7.1.2-35 Q16-HDRI: exact RGBA8 output, or unchanged destination on failure.
        expect(Buffer.from(output).toString("hex")).toBe(valid ? "a85040ff706b3bff706b3bffa85040ffa85040ff" : "4b454550");
        if (valid) expect(stderr).toBe("");
        else expect(stderr).not.toBe("");
    });

    it(`sync carries the resolved color limit into a later shared palette`, async () => {
        const outputs: Uint8Array[] = [];
        for (const value of ["2", "%[option:n]"]) {
            const files = new Map<string, Uint8Array>();

            const args = ["xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append",
                "-set", "option:n", "2", "+dither", "-colors", value, "-set", "option:n", "5",
                "xc:blue", "+remap", "+append", "-depth", "8", "rgba:/out"];
            const result = runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            outputs.push(files.get("/out")!);
        }
        expect(outputs[1]).toEqual(outputs[0]);
    });

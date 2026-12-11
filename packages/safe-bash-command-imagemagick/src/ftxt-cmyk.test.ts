import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { name: "RGB control", args: ["xc:red"], expected: "65535,0,0" },
        { name: "CMYK", args: ["xc:red", "-colorspace", "CMYK"], expected: "0,65535,65535,0" },
        { name: "CMYK with alpha", args: ["xc:red", "-colorspace", "CMYK", "-alpha", "set"], expected: "0,65535,65535,0,65535" },
        { name: "disabled alpha", args: ["xc:red", "-colorspace", "CMYK", "-alpha", "set", "-alpha", "off"], expected: "0,65535,65535,0" },
        { name: "black ink", args: ["xc:black", "-colorspace", "CMYK"], expected: "0,0,0,65535" },
        { name: "independent black and alpha", args: ["xc:cmyka(0,255,255,255,0)"], expected: "0,65535,65535,65535,0" },
    ])(`writes FTXT channels (sync): $name`, async ({ args, expected }) => {

        const argv = [...args, "ftxt:-"];
        let stdout = "", stderr = "";
        const result = runConvertCliSync(argv, new Map());
        if (typeof result.stdout === "string") stdout = result.stdout;
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toBe(`0,0:${expected}\n`);
    });

    it.each(["ftxt:/out.dat", "/out.ftxt"])(`writes CMYK file rows across storage chunks (sync): %s`, async target => {

        const files = new Map<string, Uint8Array>();
        const args = ["-size", "1x4097", "xc:cmyka(255,0,255,255,0)", "-define", "ftxt:format=\\x/\\y=\\c\\n", target];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
        const path = target.startsWith("ftxt:") ? target.slice(5) : target;
        const bytes = files.get(path);
        expect(new TextDecoder().decode(bytes)).toBe(Array.from({ length: 4097 }, (_, y) => `0/${y}=65535,0,65535,65535,0\n`).join(""));
    });

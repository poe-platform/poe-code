import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { alpha: "off", primitive: "color", fill: "#ff003040", expected: "ff003040000000ff204060ff" },
        { alpha: "off", primitive: "alpha", fill: "#ff003040", expected: "20406040000000ff204060ff" },
        { alpha: "deactivate", primitive: "color", fill: "#ff003040", expected: "ff003040000000ff204060ff" },
        { alpha: "deactivate", primitive: "alpha", fill: "#ff003040", expected: "20406040000000ff204060ff" },
        { alpha: "", primitive: "color", fill: "#ff003040", expected: "ff003040000000ff20406080" },
        { alpha: "opaque", primitive: "color", fill: "#ff003040", expected: "ff003040000000ff204060ff" },
        { alpha: "off", primitive: "color", fill: "red", expected: "ff0000ff000000ff204060ff" },
    ])(`sync: $primitive point with alpha '$alpha' and fill $fill`, async ({ alpha, primitive, fill, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#20406080", "xc:#000000ff", "xc:#20406080", "+append",
            ...(alpha ? ["-alpha", alpha] : []), "-fill", fill, "-draw", `${primitive} 0,0 point`,
            "-depth", "8", "rgba:out.rgba"];

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out.rgba")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

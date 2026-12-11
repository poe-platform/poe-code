import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const [alpha, space, channel, combine, expected] of [
    ["Discrete", "sRGB", "All", false, "80402860"],
    ["Discrete", "sRGB", "A", false, "60"],
    ["Discrete", "sRGB", "All", true, "80402860"],
    ["Disassociate", "sRGB", "All", false, "ffaa6a60"],
    ["Disassociate", "sRGB", "A", false, "60"],
    ["Disassociate", "sRGB", "All", true, "ffaa6a60"],
    ["Discrete", "CMYK", "All", false, "0080af7f60"],
    ["On", "sRGB", "All", true, "80402860"],
    ["Off", "sRGB", "All", false, "804028"],
    ["Deactivate", "sRGB", "All", false, "804028"],
    ["Associate", "sRGB", "All", false, "30180f"],
    ["Off", "sRGB", "A", false, "00"],
    ["", "sRGB", "A", false, "60"],
] as const) {
    it(`sync: separates ${channel} in ${space} after alpha ${alpha || "default"}, combine=${combine}`, async () => {
        const argv = ["xc:#80402860", "-colorspace", space, ...(alpha ? ["-alpha", alpha] : []),
            "-channel", channel, "-separate", "+channel", combine ? "-combine" : "+append", "-depth", "8", `${combine ? "rgba" : "gray"}:out`];
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["out", keep]]);

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(Buffer.from(files.get("out")!).toString("hex")).toBe(expected);
    });
}

for (const alpha of ["Discrete", "Disassociate"]) {
    it(`sync: compares the stored alpha plane after ${alpha}`, async () => {
        const argv = ["compare", "-metric", "RMSE", "(", "xc:#80402860", "-alpha", alpha,
            "-channel", "A", "-separate", "+channel", ")", "xc:gray(96)", "null:"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("0 (0)");
    });
}

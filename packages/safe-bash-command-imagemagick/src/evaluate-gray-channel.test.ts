import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray has one color channel, selected by R.
const cases = [
    { name: "Gray R", args: ["xc:red", "-colorspace", "Gray", "-channel", "R", "-evaluate", "set", "100%", "+channel", "-depth", "8", "rgba:out"], output: "ffffffff" },
    { name: "Gray G", args: ["xc:red", "-colorspace", "Gray", "-channel", "G", "-evaluate", "set", "100%", "+channel", "-depth", "8", "rgba:out"], output: "363636ff" },
    { name: "Gray metadata", args: ["xc:red", "-colorspace", "Gray", "-format", "%[colorspace]|%r", "info:out"], output: "Gray|DirectClass Gray " },
    { name: "sRGB G", args: ["xc:#806020", "-channel", "G", "-evaluate", "set", "100%", "+channel", "-depth", "8", "rgba:out"], output: "80ff20ff" },
    { name: "sRGB R", args: ["xc:#806020", "-channel", "R", "-evaluate", "set", "100%", "+channel", "-depth", "8", "rgba:out"], output: "ff6020ff" },
];

    it.each(cases)(`sync: evaluates the logical channel for $name`, async ({ args, output }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString(args.at(-1) === "info:out" ? "utf8" : "hex")).toBe(output);
    });

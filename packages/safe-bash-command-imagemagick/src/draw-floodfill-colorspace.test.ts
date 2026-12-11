import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: flood fill paints in the working colorspace.

    for (const connected of [false, true]) it.each([
        { space: "Gray", expected: "cf468380" },
        { space: "RGB", expected: "e98fbe80" },
        { space: "sRGB", expected: "cf468380" }
    ])(`sync: color floodfill paints its $space seed (connected=${connected})`, async ({ space, expected }) => {
        const files = new Map<string, Uint8Array>();

        const input = Buffer.from("34a05cff34a05cffffffffff34a05cff", "hex");
        files.set("in", input);

        const argv = [...(connected ? ["-size", "4x1", "-depth", "8", "rgba:in"] : ["xc:#34a05c"]),
            "-colorspace", space, "-fill", "#cf468380",
            "-draw", "color 0,0 floodfill", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(connected
            ? expected + expected + "ffffffff" + (space === "Gray" ? "848484ff" : "34a05cff") : expected);
    });

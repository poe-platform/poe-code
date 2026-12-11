import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects -colors without an image and preserves the destination.

    it.each([
        { name: "colors before the first image", before: ["+dither", "-colors", "2"], after: [], exitCode: 1, expected: "4b454550" },
        { name: "colors after the image", before: [], after: ["+dither", "-colors", "2"], exitCode: 0, expected: "a85040ff706b3bff706b3bffa85040ffa85040ff" },
        { name: "no quantization", before: [], after: [], exitCode: 0, expected: "b03010ff302010ff505080ffa07070ffd0d020ff" },
    ])(`sync: $name matches native status and destination bytes`, async ({ before, after, exitCode, expected }) => {
        const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

        const args = [...before, "xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append", ...after, "-depth", "8", "rgba:/out"];
        let stderr = "";
        const result = runMagickCliSync(args, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        const output = files.get("/out")!;
        expect(result.exitCode, stderr).toBe(exitCode);
        expect(Buffer.from(output).toString("hex")).toBe(expected);
        if (exitCode) expect(stderr).toContain("no images found for operation '-colors'");
        else expect(stderr).toBe("");
    });

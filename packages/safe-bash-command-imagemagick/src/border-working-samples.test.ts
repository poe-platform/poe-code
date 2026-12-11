import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI clamps Over compositing, but retains Copy samples.

    it.each([
        { name: "translucent above-range source", color: "#203050c0", amount: "100%", border: true, compose: "Over", expected: "00000000" },
        { name: "opaque above-range source", color: "#203050", amount: "100%", border: true, compose: "Over", expected: "00000000" },
        { name: "in-range source", color: "#203050c0", amount: "0", border: true, compose: "Over", expected: "2e3549e0" },
        { name: "Copy preserves above-range samples", color: "#203050c0", amount: "100%", border: true, compose: "Copy", expected: "203050c0" },
        { name: "evaluate preserves above-range samples", color: "#203050c0", amount: "100%", border: false, compose: "Over", expected: "203050c0" },
    ])(`sync: $name`, async ({ color, amount, border, compose, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [`xc:${color}`, "-evaluate", "add", amount,
            ...(border ? ["-compose", compose, "-bordercolor", "#80502080", "-border", "1"] : []),
            "-evaluate", "subtract", amount, ...(border ? ["-crop", "1x1+1+1", "+repage"] : []), "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });

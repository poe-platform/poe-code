import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes from the reported PPM fixture.

    it.each([
        { name: "region", mask: ["-region", "1x1+1+0"], reset: ["+region"], expected: "0aa5" },
        { name: "partial write mask", mask: ["-write-mask", "/in.ppm"], reset: ["+write-mask"], expected: "e485" },
        { name: "unmasked control", mask: [], reset: [], expected: "f5a5" },
    ])(`sync: solarizes Meta0 with $name`, async ({ mask, reset, expected }) => {
        const argv = ["/in.ppm", "-channel-fx", "red=>meta0", ...mask,
            "-channel", "Meta0", "-solarize", "0", ...reset,
            "-channel", "Meta0", "-separate", "-depth", "8", "gray:/out"];

        const files = new Map<string, Uint8Array>();
        const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);

        files.set("/in.ppm", input);

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });

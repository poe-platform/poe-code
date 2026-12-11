import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: charcoal removes the alpha channel.

    it.each([
        { colors: ["50586070", "789080b0", "d0c0a090"], geometry: "2x1", expected: "353535ffadadadff333333ff" },
        { colors: ["50586070", "789080b0", "d0c0a090"], geometry: "1x1", expected: "131313ff7f7f7ffff8f8f8ff" },
        { colors: ["505860b0", "789080b0", "d0c0a0b0"], geometry: "2x1", expected: "ebebebff737373ff141414ff" }
    ])(`sync: preserves partial-alpha charcoal precision for $colors at $geometry`, async ({ colors, geometry, expected }) => {
        const argv = [...colors.map(color => `xc:#${color}`), "+append", "-charcoal", geometry, "-depth", "8", "rgba:out"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
    it.each([
        { operators: ["-alpha", "Activate"], output: ["-depth", "8", "rgba:out"], expected: Uint8Array.of(64, 128, 160, 128) },
        ...[[], ["-alpha", "Discrete"], ["-alpha", "Deactivate"], ["-alpha", "Off"]].flatMap(alpha => [
            { operators: [...alpha, "-charcoal", "1x1"], output: ["-format", "%[channels]", "info:out"], expected: "gray  1.0" },
            { operators: [...alpha, "-charcoal", "1x1"], output: ["-depth", "8", "rgba:out"], expected: Uint8Array.of(255, 255, 255, 255) },
            { operators: [...alpha, "-charcoal", "1x1", "-alpha", "Activate"], output: ["-depth", "8", "rgba:out"], expected: Uint8Array.of(255, 255, 255, 0) }
        ])
    ])(`sync: matches charcoal alpha state after $operators with $output`, async ({ operators, output, expected }) => {
        const argv = ["xc:#4080a080", ...operators, ...output];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(bytes).toEqual(typeof expected === "string" ? new TextEncoder().encode(expected) : expected);
    });

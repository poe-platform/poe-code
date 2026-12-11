import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI frame-list expressions and literal controls.

    for (const grouped of [false, true]) {
        it.each([
            { angle: "%[fx:n*6]", expected: "44x42;44x42;" },
            { angle: "%[fx:t*12]", expected: "36x34;44x42;" },
            { angle: "0", expected: "36x34;36x34;" },
            { angle: "12", expected: "44x42;44x42;" },
        ])(`sync, grouped=${grouped}: evaluates polaroid $angle against the frame list`, async ({ angle, expected }) => {
            const input = Buffer.concat([Buffer.from("P6\n8 6\n255\n"), Buffer.from(Array.from({ length: 144 }, (_, i) => (i * 37 + 19) % 256))]);
            const files = new Map([["im.ppm", input], ["out", Buffer.from("KEEP")]]);

            const argv = ["-seed", "7", ...(grouped ? ["("] : []), "im.ppm", "im.ppm", "-polaroid", angle, ...(grouped ? [")"] : []), "-format", "%wx%h;", "info:out"];

            const stderr = "";
            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, stderr || (typeof result.stderr === "string" ? result.stderr : "")).toBe(0);
            const output = files.get("out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }

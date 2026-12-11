import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI uses a 1e-12 quantum-unit gray tolerance.

    for (const channel of ["R", "G", "B"]) {
        for (const meta of [false, true]) {
            it.each([
                { amount: "1e-13", expected: "ffffff" },
                { amount: "1e-9", expected: "000000" },
                { amount: "0", expected: "ffffff" },
            ])(`sync: +negate after adding $amount to ${channel} (meta=${meta})`, async ({ amount, expected }) => {
                const argv = ["xc:black", ...(meta ? ["-duplicate", "4", "-combine"] : []),
                    "-channel", channel, "-evaluate", "Add", amount, "+channel", "+negate",
                    ...(meta ? ["-channel", "Meta0", "-separate", "+channel"] : []),
                    "-depth", "8", "rgb:/out"];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(argv, files);
                expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
                const output = files.get("/out")!;
                expect(Buffer.from(output).toString("hex")).toBe(expected);
            });
        }
    }

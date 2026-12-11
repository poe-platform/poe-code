import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps the separate alpha sample when adding transparent padding.

    for (const evaluate of [false, true]) for (const depth of [8, 16]) {
        it.each([
            { alpha: "Discrete", operation: "-border", geometry: "1x0", output: "separate", expected: "006000" },
            { alpha: "Disassociate", operation: "-border", geometry: "1x0", output: "separate", expected: "006000" },
            { alpha: "Discrete", operation: "-border", geometry: "1x0", output: "activate", expected: "000000008040206000000000" },
            { alpha: "On", operation: "-border", geometry: "1x0", output: "separate", expected: "006000" },
            { alpha: "Discrete", operation: "-extent", geometry: "2x1", output: "separate", expected: "6000" },
            { alpha: "Off", operation: "-border", geometry: "1x0", output: "activate", expected: "00000000804020ff00000000" },
        ])(`sync: $alpha $operation then $output (evaluate=${evaluate}, depth=${depth})`, async ({ alpha, operation, geometry, output, expected }) => {
            const files = new Map([["out", Buffer.from("KEEP")]]);

            const argv = ["xc:#80402060", ...(evaluate ? ["-evaluate", "Add", "0"] : []), "-alpha", alpha, "-background", "none", "-bordercolor", "none", operation, geometry,
                ...(output === "separate" ? ["-channel", "A", "-separate", "+channel"] : ["-alpha", "Activate"]),
                "-depth", String(depth), `${output === "separate" ? "gray" : "rgba"}:out`];

            const result = runMagickCliSync(argv, files);
            expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const bytes = files.get("out")!;
            const samples = Array.from(Buffer.from(expected, "hex"));
            expect(Array.from(bytes)).toEqual(depth === 16 ? samples.flatMap(value => [value, value]) : samples);
        });
    }

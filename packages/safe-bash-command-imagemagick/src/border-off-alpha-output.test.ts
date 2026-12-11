import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI activates transparent border alpha after alpha Off.

    for (const depth of [8, 16]) {
        it.each([
            { output: "activate", background: "none", expected: "00000000804020ff00000000" },
            { output: "direct", background: "none", expected: "00000000804020ff00000000" },
            { output: "separate", background: "none", expected: "00ff00" },
            { output: "direct", background: "white", expected: "ffffffff804020ffffffffff" },
        ])(`sync: border after alpha Off then $output on $background (depth=${depth})`, async ({ output, background, expected }) => {
            const files = new Map([["out", Buffer.from("KEEP")]]);

            const argv = ["xc:#80402060", "-alpha", "Off", "-background", background, "-bordercolor", background, "-border", "1x0",
                ...(output === "separate" ? ["-channel", "A", "-separate", "+channel"] : output === "activate" ? ["-alpha", "Activate"] : []),
                "-depth", String(depth), `${output === "separate" ? "gray" : "rgba"}:out`];

            const result = runMagickCliSync(argv, files);
            expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const bytes = files.get("out")!;
            const samples = Array.from(Buffer.from(expected, "hex"));
            expect(Array.from(bytes)).toEqual(depth === 16 ? samples.flatMap(value => [value, value]) : samples);
        });
    }

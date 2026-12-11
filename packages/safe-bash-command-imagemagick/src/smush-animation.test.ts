import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operation of ["-smush", "+smush", "control"]) {
        it.each([
            { name: "delay", settings: ["-delay", "17"], expected: "17 Undefined;" },
            { name: "disposal", settings: ["-dispose", "Background"], expected: "0 Background;" },
            { name: "exact ticks", settings: ["-delay", "17x2000", "-dispose", "Previous"], expected: "17 Previous;" },
        ])(`sync: ${operation} retains source $name`, async ({ settings, expected }) => {
            // ImageMagick 7.1.2-35: smush retains the first frame's animation properties.
            const argv = [...settings, "-size", "2x3", "xc:#8040c080", "-size", "3x2", "xc:#30905040",
                ...(operation === "control" ? [] : [operation, "0"]), "-format", "%T %D;", "info:/out"];
            const files = new Map<string, Uint8Array>([["/out", new TextEncoder().encode("KEEP")]]);

            const result = runConvertCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected.repeat(operation === "control" ? 2 : 1));
        });
    }

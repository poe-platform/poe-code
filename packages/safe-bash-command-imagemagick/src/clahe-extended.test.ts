import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["A", true, "9b6e3a60b2ffffa0cface0ea"],
        ["RGB", true, "7d532060268d8da09474a4ea"],
        ["A", false, "8056236040a0a0a09070a0ea"],
        ["RGB", false, "8056236040a0a0a09070a0ea"],
    ] as const)(`preserves extended %s samples through CLAHE=%s via sync`, async (channel, filter, expected) => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const args = ["xc:#80562360", "xc:#40a0a0a0", "xc:#9070a0ea", "+append",
            "-channel", channel, "-evaluate", "multiply", "2", "+channel",
            ...(filter ? ["-clahe", "2x2+16+2"] : []),
            "-channel", channel, "-evaluate", "divide", "2", "+channel", "-depth", "8", "rgba:out"];
        let exitCode: number, stderr = "";
        {
            const result = runConvertCliSync(args, files);
            exitCode = result.exitCode;
            stderr = result.stderr;
        }
        expect(exitCode, stderr).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

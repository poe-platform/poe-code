import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI raw RGBA output.

    for (const operation of ["associate", "disassociate"] as const) it.each([
        { selection: ["-channel", "R"], associate: "093456ff", disassociate: "243456ff" },
        { selection: ["-channel", "G"], associate: "121a56ff", disassociate: "126856ff" },
        { selection: ["-channel", "B"], associate: "12342bff", disassociate: "1234abff" },
        { selection: ["-channel", "RG"], associate: "091a56ff", disassociate: "246856ff" },
        { selection: ["-channel", "A"], associate: "123456ff", disassociate: "123456ff" },
        { selection: [], associate: "091a2bff", disassociate: "2468abff" },
        { selection: ["-channel", "R", "+channel"], associate: "091a2bff", disassociate: "2468abff" },
    ])(`sync: alpha ${operation} with $selection`, async ({ selection, ...expected }) => {
        const argv = ["xc:#12345680", ...selection, "-alpha", operation, "+channel", "-depth", "8", "rgba:out"];

        const files = new Map<string, Uint8Array>();

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex"), operation).toBe(expected[operation]);
    });

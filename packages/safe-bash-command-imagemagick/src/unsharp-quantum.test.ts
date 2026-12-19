import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runMagickCli } from "./index.js";
import cases from "./unsharp-quantum-cases.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-38 Q16-HDRI WASM outputs. The Gray/RGB
// inputs explicitly promote working samples before unsharp. Neighboring input
// values, blur and zero gain distinguish Quantum arithmetic from export rounding.
it.each(cases.cases)("preserves unsharp Quantum arithmetic: $name", async (testCase) => {
    const { input, args, expected } = testCase;
    const filesystem = createMemoryFuseFileSystem();
    try {
        await writeFuseFile(filesystem, "/in.miff", Buffer.from(cases.inputs[input as keyof typeof cases.inputs], "base64"));
        const result = await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = Buffer.from(await readFuseFile(filesystem, "/out"));
        // Floating unsharp checks the half-boundary sample. Extended-range CMYK
        // export is separate from the gain arithmetic; controls compare all bytes.
        const actual = "sample" in testCase ? output.subarray(testCase.sample! * 4, (testCase.sample! + 1) * 4) : output;
        expect(actual.toString("hex")).toBe(expected);
        expect(Buffer.from(await readFuseFile(filesystem, "/meta")).toString()).toBe("3x2");
    } finally {
        await filesystem.destroy();
    }
});

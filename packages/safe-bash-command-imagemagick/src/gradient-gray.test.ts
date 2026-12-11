import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: the first stop determines the colorspace.

    it.each([
        { stops: "gray(20%)-red", options: ["-depth", "8"], output: "rgba", expected: "333333ff1a1a1aff000000ff" },
        { stops: "gray(20%)-red", options: ["-separate", "-format", "%n;"], output: "info", expected: "1;" },
        { stops: "gray(20%)-gray(70%)", options: ["-format", "%[colorspace]/%[channels]"], output: "info", expected: "Gray/gray  1.0" },
        { stops: "red-gray(20%)", options: ["-depth", "8"], output: "rgba", expected: "ff0000ff991a1aff333333ff" },
        { stops: "red-gray(20%)", options: ["-separate", "-format", "%n;"], output: "info", expected: "3;3;3;" },
    ])(`sync: gradient:$stops $options $output`, async ({ stops, options, output, expected }) => {
        const argv = ["-size", "3x1", `gradient:${stops}`, ...options, `${output}:-`];

        const files = new Map<string, Uint8Array>();

        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString(output === "info" ? "utf8" : "hex")).toBe(expected);
    });

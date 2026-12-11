import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, C,M,Y,K,A or R,G,B,A bytes at depth 8.

    it.each([
        { channel: [], strength: "0", output: "cmyka", expected: "ac006c5f80" },
        { channel: [], strength: "65%", output: "cmyka", expected: "c049532180" },
        { channel: [], strength: "100%", output: "cmyka", expected: "ca71460080" },
        { channel: [], strength: "65%", output: "rgba", expected: "379e9580" },
        { channel: ["-channel", "Default"], strength: "65%", output: "cmyka", expected: "c049532180" },
        { channel: ["-channel", "CMYK"], strength: "65%", output: "cmyka", expected: "c049532180" },
        { channel: ["-channel", "All"], strength: "65%", output: "cmyka", expected: "c049532180" },
        { channel: ["-channel", "CMY"], strength: "65%", output: "cmyka", expected: "c049535f80" },
        { channel: ["-channel", "K"], strength: "65%", output: "cmyka", expected: "ac006c2180" },
        { channel: ["-channel", "CMY", "+channel"], strength: "65%", output: "cmyka", expected: "c049532180" },
    ])(`sync: CMYK colorize $strength with $channel into $output`, async ({ channel, strength, output, expected }) => {

        const args = ["xc:#34a05c80", "-colorspace", "CMYK", ...channel, "-fill", "#ca7146", "-colorize", strength,
            "+channel", ...(output === "rgba" ? ["-colorspace", "sRGB"] : []), "-depth", "8", `${output}:-`];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });

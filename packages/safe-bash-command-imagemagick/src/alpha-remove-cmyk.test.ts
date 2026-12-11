import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI bytes, including decoded PNG32 output.

    it.each([
        { name: "white CMYK inks", background: "white", output: "cmyka", expected: "e4b27f55ff" },
        { name: "black CMYK inks", background: "black", output: "cmyka", expected: "65330055ff" },
        { name: "black separation", background: "white", options: ["-channel", "K", "-separate"], output: "gray", expected: "55" },
        { name: "converted RGB", background: "white", options: ["-colorspace", "sRGB"], output: "rgba", expected: "123455ff" },
        { name: "saved PNG", background: "white", options: ["-colorspace", "sRGB"], output: "PNG32", expected: "123455ff" },
        { name: "opaque CMYK control", background: "white", color: "#123456ff", options: ["-colorspace", "sRGB"], output: "rgba", expected: "123456ff" },
        { name: "sRGB control", background: "white", space: "sRGB", options: ["-colorspace", "sRGB"], output: "rgba", expected: "8899aaff" },
    ])(`sync: $name`, async ({ background, options = [], output, expected, color = "#12345680", space = "CMYK" }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [`xc:${color}`, "-colorspace", space, "-background", background, "-alpha", "Remove", ...options, "-depth", "8", `${output}:-`];

        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(output === "PNG32" ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
    });

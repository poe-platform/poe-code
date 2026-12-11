import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const inputs = ["204080", "905030", "7010b0", "807040", "40a0b0", "2070c0"].map(color => `xc:#${color}`);
// Native ImageMagick 7.1.2-35 Q16-HDRI: CMYK keeps five planes only with alpha enabled.
const cases = [
    { count: 4, alpha: "on", output: "cmyka", expected: "845dba20ff" },
    { count: 4, alpha: "off", output: "rgba", expected: "6c8d3dff" },
    { count: 5, alpha: "on", output: "cmyka", expected: "845dba2033" },
    { count: 5, alpha: "on", output: "meta0", expected: "00" },
    { count: 5, alpha: "off", output: "rgba", expected: "845dba20" },
    { count: 5, alpha: "off", output: "meta0", expected: "33" },
    { count: 6, alpha: "on", output: "rgba", expected: "845dba20" },
    { count: 6, alpha: "on", output: "meta0", expected: "33" },
    { count: 6, alpha: "off", output: "rgba", expected: "845dba20" },
    { count: 6, alpha: "off", output: "meta0", expected: "33" },
    { count: 5, alpha: "on", output: "cmyka", expected: "845dba2033", size: "513x2" },
    { count: 6, alpha: "on", output: "meta0", expected: "33", size: "513x2" },
];

    it.each(cases)(`sync: $count CMYK operands with alpha $alpha into $output ($size)`, async ({ count, alpha, output, expected, size = "1x1" }) => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const argv = ["-size", size, ...inputs.slice(0, count), "-colorspace", "CMYK", "-alpha", alpha, "-combine",
            ...(output === "meta0" ? ["-channel", "Meta0", "-separate", "+channel"] : output === "rgba" ? ["-colorspace", "sRGB"] : []),
            "-depth", "8", `${output === "meta0" ? "gray" : output}:out`];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("out")!;
        const pixel = Buffer.from(expected, "hex");
        expect(bytes.length).toBe(pixel.length * (size === "1x1" ? 1 : 513 * 2));
        expect(Buffer.from(bytes).toString("hex")).toBe(expected.repeat(bytes.length / pixel.length));
    });

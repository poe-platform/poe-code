import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: each input supplies its own intensity method.
const grouped = ["-respect-parentheses", "xc:black", "(", "xc:#ff2030"];
const cases = [
    { name: "scoped Brightness", inputs: [...grouped, "-intensity", "Brightness", ")", "xc:black"], hex: "00ff00" },
    { name: "scoped Average", inputs: [...grouped, "-intensity", "Average", ")", "xc:black"], hex: "007000" },
    { name: "scoped default", inputs: [...grouped, ")", "xc:black"], hex: "005100" },
    { name: "global Brightness", inputs: ["xc:black", "xc:#ff2030", "xc:black", "-intensity", "Brightness"], hex: "00ff00" },
    { name: "method before input", inputs: ["-respect-parentheses", "xc:black", "(", "-intensity", "Average", "xc:#ff2030", ")", "xc:black"], hex: "007000" },
    { name: "independent methods", inputs: ["-respect-parentheses", "(", "xc:#ff2030", "-intensity", "Average", ")", "(", "xc:#ff2030", "-intensity", "Brightness", ")", "xc:#ff2030"], hex: "70ff51" },
    { name: "outer override", inputs: [...grouped, "-intensity", "Brightness", ")", "xc:black", "-intensity", "Average"], hex: "007000" },
    { name: "outer reset", inputs: [...grouped, "-intensity", "Brightness", ")", "xc:black", "+intensity"], hex: "005100" },
    { name: "alpha input", inputs: ["-respect-parentheses", "xc:black", "xc:black", "xc:black", "(", "xc:#ff2030", "-intensity", "Average", ")"], output: "rgba", hex: "00000070" },
    { name: "meta input", inputs: ["-respect-parentheses", "xc:black", "xc:black", "xc:black", "xc:white", "(", "xc:#ff2030", "-intensity", "Average", ")"], after: ["-channel", "meta0", "-separate"], hex: "707070" },
    { name: "explicit colorspace", inputs: [...grouped, "-intensity", "Brightness", ")", "xc:black"], combine: ["+combine", "sRGB"], hex: "00ff00" }
];

    it.each(cases)(`sync: combine uses input intensity ($name)`, async ({ inputs, combine, after, output, hex }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const argv = [...inputs, ...(combine ?? ["-combine"]), ...(after ?? []), "-depth", "8", `${output ?? "rgb"}:/out`];

        const result = runConvertCliSync(argv, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });

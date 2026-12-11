import { expect, it } from "vitest";

import { runCompositeCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reports these option errors and retains KEEP.

for (const { options, diagnostic, output } of [
    { options: ["-notacompositeoption", "40"], diagnostic: "unrecognized option '-notacompositeoption'", output: "4b454550" },
    { options: ["-mathematics", "0,1,0,0"], diagnostic: "unrecognized option '-mathematics'", output: "4b454550" },
    { options: ["-distort", "SRT", "0"], diagnostic: "invalid argument for option '-distort': SRT", output: "4b454550" },
    { options: [], diagnostic: "", output: "0a141e28323c46505a" },
    { options: ["-strip"], diagnostic: "", output: "0a141e28323c46505a" },
    { options: ["-distort", "0x0"], diagnostic: "", output: "838d97838d97838d97" },
])
it(`sync: composite ${options.join(" ") || "control"} preserves native diagnostics and output`, async () => {
    const files = new Map([
        ["/left.ppm", new TextEncoder().encode("P3\n3 1\n255\n10 20 30  40 50 60  70 80 90\n")],
        ["/right.ppm", new TextEncoder().encode("P3\n3 1\n255\n101 111 121  131 141 151  161 171 181\n")],
        ["/out.raw", new TextEncoder().encode("KEEP")],
    ]);

    const args = [...options, "/left.ppm", "/right.ppm", "rgb:/out.raw"];
    let stdout = "", stderr = "";
    let exitCode: number;
    {
        ({ exitCode, stdout, stderr } = runCompositeCliSync(args, files));
    }
    expect(exitCode).toBe(diagnostic ? 1 : 0);
    expect(stdout).toBe("");
    expect(stderr).toBe(diagnostic ? `composite: ${diagnostic}\n` : "");
    const bytes = files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(output);
});

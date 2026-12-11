import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: separated alpha after a zero warp.

for (const [alpha, warp, expected] of [
    ["Disassociate", "-swirl", "00"],
    ["Disassociate", "-implode", "00"],
    ["Disassociate", "", "60"],
    ["Discrete", "-swirl", "60"],
    ["Discrete", "-implode", "60"],
    ["On", "-swirl", "60"],
    ["On", "-implode", "60"],
    ["Off", "-swirl", "00"],
    ["Off", "-implode", "00"],
] as const) {
    it(`sync: separates alpha after ${alpha} and ${warp || "no warp"}`, async () => {
        const argv = ["xc:#80402060", "-alpha", alpha, ...(warp ? [warp, "0"] : []),
            "-channel", "A", "-separate", "+channel", "-depth", "8", "gray:out"];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
}

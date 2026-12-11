import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: inactive alpha stays extractable without enabling transparency.

it.each([
    { alpha: "Discrete", background: "#20402040", extract: false, hex: "204020ff4080c0ff204020ff" },
    { alpha: "Deactivate", background: "none", extract: false, hex: "000000ff4080c0ff000000ff" },
    { alpha: "Discrete", background: "#20402040", extract: true, hex: "408040" },
    { alpha: "Deactivate", background: "#20402040", extract: true, hex: "408040" },
    { alpha: "On", background: "#20402040", extract: false, hex: "204020404080c08020402040" },
])(`sync: wave preserves $alpha alpha with background=$background and extract=$extract`, async ({ alpha, background, extract, hex }) => {

    const argv = ["xc:#4080c080", "-alpha", alpha, "-background", background, "-interpolate", "Nearest", "-wave", "1x4",
        ...(extract ? ["-alpha", "extract"] : []), "-depth", "8", extract ? "gray:-" : "rgba:-"];
    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(bytes).toString("hex")).toBe(hex);
});

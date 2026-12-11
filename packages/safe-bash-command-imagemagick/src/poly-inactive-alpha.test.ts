import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference pixels.

for (const png of [false, true])
it.each([
    { after: [], expected: "c09084ff" },
    { after: ["-alpha", "Extract"], expected: "000000ff" },
    { after: ["-alpha", "Activate"], expected: "c0908400" },
])(`sync: poly Off/Deactivate $after, png=${png}`, async ({ after, expected }) => {
    const argv = ["-respect-parentheses", "(", "xc:#80402020", "-alpha", "Off", ")",
        "(", "xc:#2080c0c0", "-alpha", "Deactivate", ")", "-poly", "1,2 0.5,0",
        ...after, "-depth", "8", png ? "PNG32:-" : "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(png ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
});

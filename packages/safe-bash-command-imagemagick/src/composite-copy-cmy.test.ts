import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: RGB channel copies retain destination alpha.

it.each([
    { compose: "CopyCyan", flatten: false, hex: "24443380" },
    { compose: "CopyMagenta", flatten: false, hex: "aa683380" },
    { compose: "CopyYellow", flatten: false, hex: "aa44ac80" },
    { compose: "CopyRed", flatten: false, hex: "24443380" },
    { compose: "CopyGreen", flatten: false, hex: "aa683380" },
    { compose: "CopyBlue", flatten: false, hex: "aa44ac80" },
    { compose: "CopyCyan", flatten: true, hex: "aa5533702455337024553370" },
    { compose: "CopyRed", flatten: true, hex: "aa5533702455337024553370" },
])(`sync: $compose with flatten=$flatten preserves other channels and alpha`, async ({ compose, flatten, hex }) => {
    const args = flatten
        ? ["-size", "3x1", "xc:#aa443380", "(", "-size", "2x1", "xc:#2468acb0", "-repage", "3x1+1+0", ")",
            "-background", "#33553370", "-compose", compose, "-flatten", "-depth", "8", "rgba:-"]
        : ["-size", "1x1", "xc:#aa443380", "xc:#2468acb0", "-compose", compose, "-composite", "-depth", "8", "rgba:-"];

    {
        const files = new Map<string, Uint8Array>();
        args[args.length - 1] = "rgba:/out";
        const result = runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    }
});

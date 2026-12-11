import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each(["(0x2)", "0x2", "0x2!", "0x2%"])(`uses the enclosed sharpen geometry %s (sync)`, async geometry => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#50406080", "xc:#a08090c0", "+append", "-sharpen", geometry, "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, including sharpened alpha.
    expect(Buffer.from(output).toString("hex")).toBe("17123e67b28f9bd9");
});

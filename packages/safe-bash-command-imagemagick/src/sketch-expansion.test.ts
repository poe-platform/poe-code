import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1.

for (const [setup, geometry, expected] of [
    [["-set", "option:shape", "1x1+30"], "%[option:shape]", "4a93ddffffff70ff"],
    [[], "%[fx:1]x1+30", "4a93ddffffff70ff"],
    [[], "1x1+30", "4a93ddffffff70ff"],
    [[], "0x1", "4a95dfffffff77ff"]
] as const)
it(`sync expands sketch geometry ${geometry}`, async () => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-seed", "42", "xc:#204060", "xc:#b06020", "+append",
        ...setup, "-sketch", geometry, "-depth", "8", "rgba:-"];

    const chunks: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});

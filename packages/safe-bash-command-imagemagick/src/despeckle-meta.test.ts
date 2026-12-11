import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    ["Meta0", "Meta0", "70"],
    ["Default", "Meta0", "70"],
    ["R", "Meta0", "80"],
    ["R", "R", "40"],
    ["Meta0", "R", "50"],
])(`despeckles selected extra channels: %s, read %s (sync)`, async (channel, outputChannel, expected) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#505050", "-duplicate", "3", "xc:#808080", "-combine", "-channel", channel!, "-despeckle", "+channel", "-channel", outputChannel!, "-separate", "+channel", "-depth", "8", "gray:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, selected extra channels and unselected-channel preservation.
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});

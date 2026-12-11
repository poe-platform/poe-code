import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: CLUT makes indexed sources DirectClass.

it.each([
    { indexed: true, cycle: true, info: false, expected: "319290ff5e857bff" },
    { indexed: true, cycle: false, info: false, expected: "5e857b78319290b2" },
    { indexed: false, cycle: true, info: false, expected: "319290ff5e857bff" },
    { indexed: true, cycle: false, info: true, expected: "DirectClass sRGB Alpha 2" },
])(`sync: CLUT indexed=$indexed cycle=$cycle info=$info`, async ({ indexed, cycle, info, expected }) => {
    const argv = ["(", "xc:#173e5970", "xc:#b56829cf", "+append", ...(indexed ? ["-colors", "2"] : []), ")",
        "(", "xc:#7258b433", "xc:#2ba761cf", "+append", ")", "-clut", ...(cycle ? ["-cycle", "1"] : []),
        ...(info ? ["-format", "%r %k", "info:"] : ["-depth", "8", `rgba:${"/out"}`])];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const actual = info && true && typeof result.stdout === "string" ? result.stdout
        : Buffer.from(files.get("/out")!).toString("hex");
    expect(info ? actual.trim() : actual).toBe(expected);
});

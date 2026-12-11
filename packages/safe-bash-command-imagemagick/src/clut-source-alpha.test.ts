import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 results after reactivating source alpha.

it.each([
    { alpha: "Discrete", table: "transparent", expected: "76aac870" },
    { alpha: "Discrete", table: "rgb", expected: "204060ff" },
    { alpha: "Discrete", table: "opaque", expected: "204060ff" },
    { alpha: "Activate", table: "transparent", expected: "76aac870" },
    { alpha: "Deactivate", table: "transparent", expected: "76aac880" },
    { alpha: "Deactivate", table: "rgb", expected: "20406080" },
])(`sync: CLUT maps stored source alpha=$alpha with $table table`, async ({ alpha, table, expected }) => {
    const argv = ["(", "xc:#20406080", "-alpha", alpha, ")",
        "(", table === "rgb" ? "xc:black" : "xc:#00000020", table === "rgb" ? "xc:white" : "xc:#ffffffc0",
        "+append", ...(table === "opaque" ? ["-alpha", "Opaque"] : []), ")",
        "-clut", "-alpha", "activate", "-depth", "8", `rgba:${"/out"}`];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const hex = Buffer.from(files.get("/out")!).toString("hex");
    expect(hex).toBe(expected);
});

import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: unselected channels retain destination samples.

for (const layers of [false, true])
it.each([
    { settings: ["-channel", "R"], compose: "Src", hex: "e04eaacc" },
    { settings: ["-channel", "Alpha"], compose: "Src", hex: "164eaa88" },
    { settings: ["-channel", "G,B"], compose: "Src", hex: "169b56cc" },
    { settings: ["-channel", "R"], compose: "Over", hex: "8d4eaacc" },
    { settings: [], compose: "Src", hex: "e09b5688" },
    { settings: ["-channel", "R", "+channel"], compose: "Src", hex: "e09b5688" },
])(`sync, layers=${layers}: $compose with $settings preserves RGBA`, async ({ settings, compose, hex }) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#164eaacc", ...(layers ? ["null:"] : []), "xc:#e09b5688",
        ...settings, "-compose", compose, ...(layers ? ["-layers", "Composite"] : ["-composite"]),
        "-depth", "8", "rgba:/out.raw"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    const bytes = files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(hex);
});

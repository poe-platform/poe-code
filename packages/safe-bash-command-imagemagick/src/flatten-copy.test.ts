import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const depth of [8, 16])
for (const operation of [["-flatten"], ["-layers", "flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "mosaic"], ["-composite"]])
it.each([
    { compose: "CopyRed", hex: "306030ff", hex16: "304560603030ffff" },
    { compose: "CopyCyan", hex: "306030ff", hex16: "304560603030ffff" },
    { compose: "CopyGreen", hex: "207030ff", hex16: "202070893030ffff" },
    { compose: "CopyMagenta", hex: "207030ff", hex16: "202070893030ffff" },
    { compose: "CopyBlue", hex: "2060b0ff", hex16: "20206060b0abffff" },
    { compose: "CopyYellow", hex: "2060b0ff", hex16: "20206060b0abffff" },
    { compose: "CopyAlpha", hex: "20603080", hex16: "20206060303080cd" },
    { compose: "CopyOpacity", hex: "20603080", hex16: "20206060303080cd" }
])(`sync ${operation.join(" ")} honors $compose at depth ${depth}`, async ({ compose, hex, hex16 }) => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out", keep]]);

    const argv = [...(operation[0] === "-composite" ? ["xc:#206030"] : []), depth === 16 ? "xc:#30457089b0ab80cd" : "xc:#3070b080",
        "-background", "#206030", "-compose", compose, ...operation, "-depth", String(depth), "-endian", "MSB", "rgba:/out"];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(depth === 16 ? hex16 : hex);
});

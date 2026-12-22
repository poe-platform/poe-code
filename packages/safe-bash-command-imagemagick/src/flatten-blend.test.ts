import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, exported as RGBA8.
const blends = [
    { compose: "Multiply", expected: "134529ff" },
    { compose: "Screen", expected: "358378ff" },
    // 7.1.2-37 Darken keeps the darker opaque background in every channel.
    { compose: "Darken", expected: "206030ff" },
    { compose: "Lighten", expected: "286870ff" },
    { compose: "HardLight", expected: "165a58ff" },
    { compose: "ColorDodge", expected: "248666ff" },
    { compose: "Exclusion", expected: "326e67ff" },
];

for (const operation of [["-flatten"], ["-layers", "flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "mosaic"], ["-composite"]])
it.each([
    ...blends.map(blend => ({ ...blend, foreground: "#3070b080" })),
    { compose: "Multiply", foreground: "#3070b0ff", expected: "062a21ff" },
])(`sync ${operation.join(" ")} $compose with $foreground matches native`, async ({ compose, foreground, expected }) => {
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const args = createCommandArguments([
        ...(operation[0] === "-composite" ? ["xc:#206030"] : []), `xc:${foreground}`,
        "-background", "#206030", "-compose", compose, ...operation, "-depth", "8", "rgba:/out",
    ]);
    const result = runMagickCliSync(args.args, files);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});

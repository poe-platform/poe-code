import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI Exclusion semantics, exported as RGBA8.

for (const operation of [["-composite"], ["-layers", "merge"]])
it.each([
    { inputs: ["xc:none", "xc:#12457880"], expected: "12457880" },
    { inputs: ["xc:#12457880", "xc:#ab8900c0"], expected: "937d45e0" },
    { inputs: ["xc:#124578", "xc:#ab8900"], expected: "a58478ff" },
    { inputs: ["xc:#12457880", "xc:#ab890000"], expected: "12457880" },
    { inputs: ["xc:#12457800", "xc:#ab890000"], expected: "00000000" },
    ...(operation[0] === "-layers" ? [{ inputs: ["xc:#12457880"], expected: "12457880" }] : []),
])(`sync ${operation.join(" ")} Exclusion with $inputs matches native`, async ({ inputs, expected }) => {
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const args = createCommandArguments([
        ...inputs, "-background", "none", "-compose", "Exclusion", ...operation, "-depth", "8", "rgba:/out",
    ]);
    const result = runMagickCliSync(args.args, files);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});

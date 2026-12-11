import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: counts read the decimal prefix, not the whole number.

for (const output of ["info", "rgba"] as const)
it.each([
    { count: "2.9", exitCode: 0, colors: 2 },
    { count: "2e1", exitCode: 0, colors: 2 },
    { count: "2x3", exitCode: 0, colors: 2 },
    { count: "2%", exitCode: 0, colors: 2 },
    { count: "0x2", exitCode: 1, colors: 0 },
    { count: "-1", exitCode: 0, colors: 5 },
    { count: "2", exitCode: 0, colors: 2 },
    { count: "0", exitCode: 1, colors: 0 },
    { count: "02", exitCode: 0, colors: 2 },
    { count: "bad", exitCode: 1, colors: 0 },
])(`matches native -colors $count exit status and ${output} destination (sync)`, async ({ count, exitCode, colors }) => {
    const initial = new TextEncoder().encode("KEEP");

    const files = new Map([["/out", initial]]);

    const args = [
        ...(count === "0x2" ? ["xc:red"] : ["xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append"]),
        "-set", "option:n", "2", "+dither", "-colors", count,
        ...(output === "info" ? ["-format", "%r|%k", "info:/out"] : ["-depth", "8", "rgba:/out"]),
    ];
    let stderr = "";
    const result = runConvertCliSync(args, files);
    stderr += result.stderr;
    expect(result.exitCode).toBe(exitCode);
    if (exitCode === 0) expect(stderr).toBe("");
    else expect(stderr).not.toBe("");
    const bytes = files.get("/out")!;
    const expected = exitCode ? "KEEP" : `PseudoClass sRGB |${colors}`;
    expect(Buffer.from(bytes).toString(output === "info" || exitCode ? "utf8" : "hex"))
        .toBe(output === "info" || exitCode ? expected : colors === 2
            ? "a85040ff706b3bff706b3bffa85040ffa85040ff"
            : "b03010ff302010ff505080ffa07070ffd0d020ff");
});

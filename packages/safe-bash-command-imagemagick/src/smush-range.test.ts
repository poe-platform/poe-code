import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: clamp at composition, before later arithmetic.
const cases = [
    { name: "clamps above-range red", color: "#c04020", divide: false, expected: "ff40200000ff" },
    { name: "divides the clamped working sample", color: "#c04020", divide: true, expected: "8040200000ff" },
    { name: "preserves in-range red", color: "#504020", divide: false, expected: "a040200000ff" }
];

for (const direction of ["+smush", "-smush"])
it.each(cases)(`sync ${direction}: $name`, async ({ color, divide, expected }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["(", `xc:${color}`, "-channel", "R", "-evaluate", "Multiply", "2", "+channel", ")",
        "xc:blue", "-background", "none", direction, "0",
        ...(divide ? ["-channel", "R", "-evaluate", "Divide", "2", "+channel"] : []),
        "-depth", "8", "rgb:/out"];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});

import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

it.each([
    { options: [], expected: "85" },
    { options: ["-ping"], expected: "0" },
    { options: ["-ping", "+ping"], expected: "85" },
    { options: ["-ping", "-verbose"], expected: "85" },
    { options: ["-verbose", "-ping"], expected: "0" },
    { options: ["-ping"], expected: "0", inputs: ["/in.pgm", "+ping", "/in.pgm"], second: "85" },
    { options: [], expected: "85", inputs: ["/in.pgm", "-ping", "/in.pgm"], second: "0" }
])(`identify honors explicit ping for PGM pixel expressions (sync): $options`, async ({ options, expected, inputs, second }) => {
    const path = "/in.pgm", bytes = Buffer.from("50350a3120310a3235350a55", "hex");
    const files = new Map([[path, bytes]]);

    const args = [...options, "-format", "%wx%h:%[pixel:p{0,0}];%[pixel:1]|%[mean];", ...(inputs ?? [path])];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: `1x1:gray(${expected});gray(255)|21845;${second === undefined ? "" : `1x1:gray(${second});gray(255)|21845;`}`, stderr: "" });
});

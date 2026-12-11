import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const destination of ["out.ppm", "rgb:-"])
it.each([[], ["-verbose"], ["-verbose", "+verbose"]])(`final conversion summary (sync, ${destination}, %j)`, async (...options: string[]) => {
    const argv = ["xc:red", ...options, destination];

    const files = new Map<string, Uint8Array>();
    const chunks: Uint8Array[] = [];
    let stderr = "";

    const result = runMagickCliSync(argv, files);
    stderr += result.stderr;
    if ("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array) chunks.push(result.stdoutBytes);
    else if (typeof result.stdout === "string") chunks.push(new TextEncoder().encode(result.stdout));
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const stdout = Buffer.concat(chunks);
    const binary = destination === "rgb:-";
    if (binary) expect(stdout.subarray(0, 6).toString("hex")).toBe("ffff00000000");
    else expect((files.get(destination)!).length).toBe(19);
    const summary = stdout.subarray(binary ? 6 : 0).toString();
    if (options.at(-1) === "-verbose") expect(summary).toMatch(new RegExp(`^xc:red=>${binary ? "-" : "out\\.ppm"} XC 1x1 1x1\\+0\\+0 16-bit sRGB${binary ? "" : " 19B"} [0-9.]+u [0-9:.]+\\n$`));
    else expect(summary).toBe("");
});

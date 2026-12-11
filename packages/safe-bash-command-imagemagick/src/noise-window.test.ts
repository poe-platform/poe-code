import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const shorthand of [true, false])
it.each(["%[option:win]", "%[fx:1+2]x1", "3x1"])(`sync: NonPeak shorthand=${shorthand} window=%s`, async window => {

    const argv = ["xc:red", "xc:green", "xc:blue", "+append", "-define", "win=3x1",
        ...(shorthand ? ["-noise"] : ["-statistic", "NonPeak"]), window, "-depth", "8", "rgb:-"];
    const stdout: Uint8Array[] = [];
    let stderr = "", exitCode: number;
    {
        const result = runMagickCliSync(argv, new Map());
        ({ exitCode, stderr } = result);
        stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
    }
    // ImageMagick 7.1.2-35 rejects expressions only for the deprecated shortcut.
    const invalid = shorthand && window !== "3x1";
    expect.soft(exitCode).toBe(invalid ? 1 : 0);
    expect.soft(Buffer.concat(stdout).toString("hex")).toBe(invalid ? "" : "008000ff80ff008000");
    const warning = `magick: option has been replaced '-noise', use "-statistic NonPeak" at CLI arg 7\n`;
    if (invalid) {
        expect(stderr).toContain(warning);
        expect(stderr).toContain(`invalid argument for option '-statistic': ${window}`);
    } else {
        expect(stderr).toBe(shorthand ? warning : "");
    }
});

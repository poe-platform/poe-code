import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

it.each(["2x3+100%", "2,3,100%", "2/3+100%", "(2x3+100%)"])(`accepts native selective blur geometry %s (sync)`, async geometry => {
    const args = ["xc:#406070", "xc:#809080", "+append", "-set", "option:radius", "2", "-selective-blur", geometry, "-depth", "8", "rgb:-"];
    let output: Uint8Array;
    {
        const result = runMagickCliSync(args, new Map());
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        output = result.stdoutBytes!;
    }
    // Complete RGB8 output from ImageMagick 7.1.2-35 Q16-HDRI.
    expect(Buffer.from(output).toString("hex")).toBe("597376677d7a");
});

for (const retained of [false, true])
it.each(["501,1,10%", "501/1+10%", "(501x1+10%)", "0,10000,10%"])(`bounds native selective blur geometry %s (retained=${retained})`, async geometry => {
    const fixtureFs2 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs2.destroy());
    const result = await runMagickCli(["xc:red", "-selective-blur", geometry, "rgb:-"],
        retained ? { filesystem: (fixtureFs2), cwd: "/" } : new Map());
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Selective blur radius exceeds 500");
    expect(result.stdoutBytes?.length ?? 0).toBe(0);
});

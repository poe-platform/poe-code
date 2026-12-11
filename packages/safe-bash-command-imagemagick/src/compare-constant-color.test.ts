import { expect, it } from "vitest";

import { runCompareCli, runCompareCliSync } from "./index.js";

// Scores and statuses verified with ImageMagick 7.1.2-35 Q16-HDRI.

    for (const metric of ["NCC", "DPC", "PHASE"]) {
        it(`reports constant selected channels for ${metric} (sync)`, async () => {
            for (const { options, warn, regard } of [
                { options: ["-channel", "R"], warn: true, regard: false },
                { options: ["-channel", "R", "-regard-warnings"], warn: true, regard: true },
                { options: ["-channel", "R", "-quiet"], warn: false, regard: false },
                { options: ["-channel", "R", "-quiet", "-regard-warnings"], warn: false, regard: true },
                { options: ["-channel", "R", "-quiet", "+quiet", "-regard-warnings", "+regard-warnings"], warn: true, regard: false },
                { options: [], warn: false, regard: false },
                { options: ["-channel", "R", "+channel"], warn: false, regard: false },
            ]) {

                const args = ["-metric", metric, ...options, "xc:#203040", "xc:#204060", "null:"];
                let stdout = "", stderr = "";

                let exitCode: number;
                {
                    const result = runCompareCliSync(args, new Map());
                    ({ exitCode, stdout, stderr } = result);
                }
                const score = metric === "PHASE" ? "0 (0)" : "32767.5 (0.5)";
                expect(exitCode, args.join(" ")).toBe(regard ? 2 : metric === "PHASE" ? 0 : 1);
                expect(stdout).toBe("");
                if (warn) {
                    expect(stderr).toContain(`${score}compare: search metric is unreliable for constant-color images (${metric})`);
                } else expect(stderr).toBe(score);
            }
        });
    }

it("checks the candidate's selected range, including pixels excluded by a read mask", async () => {
    const constant = new TextEncoder().encode("P3\n2 1\n255\n32 48 64 32 64 96\n");
    const varying = new TextEncoder().encode("P3\n2 1\n255\n32 48 64 64 64 96\n");
    for (const [reference, candidate, warning] of [
        [constant, varying, false], [varying, constant, true]
    ] as const) {
        const result = await runCompareCli(["-metric", "NCC", "-channel", "R", "-read-mask", "xc:black", "a.ppm", "b.ppm", "null:"],
            new Map([["a.ppm", reference], ["b.ppm", candidate]]));
        expect(result.stderr.includes("unreliable for constant-color images")).toBe(warning);
    }
});

it("preserves search positions when warning about constant selected channels", async () => {
    const result = await runCompareCli(["-metric", "DPC", "-channel", "R", "-subimage-search", "-regard-warnings",
        "xc:#203040", "xc:#204060", "null:"], new Map());
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("32767.5 (0.5) @ 0,0 [0]compare: search metric is unreliable for constant-color images (DPC)");
});

import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";

import { onTestFinished, expect, it } from "vitest";

import { runCompareCli, runCompareCliSync } from "./index.js";

// Native ImageMagick: -size 2x2 xc:red -size 2x2 xc:blue (or green) -loop 0 gif:-
const animations = new Map([
    ["a.gif", Buffer.from("R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgACAAACAoRRACH5BAAAAAAALAAAAAACAAIAgAAA/wAAAAIChFEAOw==", "base64")],
    ["b.gif", Buffer.from("R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgACAAACAoRRACH5BAAAAAAALAAAAAACAAIAgACAAAAAAAIChFEAOw==", "base64")]
]);

const cases = [
    ["a.gif", "a.gif", "2.66667 (0.666667)", "53509.1 (0.816497)"],
    ["a.gif", "b.gif", "2.66667 (0.666667)", "53509.1 (0.816497)"],
    ["b.gif", "a.gif", "2.00261 (0.500654)", "42335.9 (0.646004)"],
    ["a.gif[0]", "a.gif[0]", "0 (0)", "0 (0)"],
    ["a.gif[0]", "a.gif[1]", "2.66667 (0.666667)", "53509.1 (0.816497)"],
    ["a.gif[0]", "b.gif", "0 (0)", "0 (0)"],
    ["a.gif[1,0]", "a.gif[1]", "2.66667 (0.666667)", "53509.1 (0.816497)"]
];

for (const [first, second, ae, rmse] of cases) {
    for (const [metric, value] of [["AE", ae!], ["RMSE", rmse!]]) {
        it(`compares the first two selected frames: ${metric} ${first} ${second}`, async () => {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [name, bytes] of animations) await writeFuseFile(filesystem, `/${name}`, bytes);
            const args = ["-metric", metric!, first!, second!, "null:"];
            const expected = { exitCode: value === "0 (0)" ? 0 : 1, stdout: "", stderr: value };

            expect(runCompareCliSync(args, animations)).toEqual(expected);
            expect(await runCompareCli(args, animations)).toEqual(expected);
            expect(await runCompareCli(args, { filesystem:filesystem, cwd: "/" })).toEqual(expected);
        });
    }
}

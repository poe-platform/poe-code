import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { selection: ["mpr:seq[2,0]"], scene: undefined, expected: "2/2/0;3/3/1;" },
        { selection: ["mpr:seq[2]"], scene: undefined, expected: "2/2/0;" },
        { selection: ["mpr:seq[0]"], scene: undefined, expected: "0/0/0;" },
        { selection: [], scene: undefined, expected: "0/0/0;1/1/1;2/2/2;3/3/3;" },
        { selection: ["mpr:seq[2,0]"], scene: "0", expected: "0/0/0;1/1/1;" },
        { selection: ["mpr:seq[2,0]"], scene: "7", expected: "7/7/0;8/8/1;" },
        { selection: ["mpr:seq[2]", "+delete", "mpr:seq[0]"], scene: undefined, expected: "0/0/0;" }
    ])(`retains the starting MPR scene (sync): $selection, scene=$scene`, async ({ selection, scene, expected }) => {
        // Default scenes match ImageMagick 7.1.2-35 Q16-HDRI.
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white",
            ...(selection.length ? ["-write", "mpr:seq", "-delete", "0-3", ...selection] : []),
            ...(scene === undefined ? [] : ["-scene", scene]),
            "-format", "%s/%[scene]/%p;", "info:out"];

        let stderr = "";
        const result = runMagickCliSync(args, files);
        stderr = String(result.stderr);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(new TextDecoder().decode(files.get("out"))).toBe(expected);
    });

    it(`retains source frame delays when numbering selected MPR scenes (sync)`, async () => {
        const files = new Map<string, Uint8Array>();
        expect(runMagickCliSync(["-delay", "4", "xc:red", "-delay", "8", "xc:lime", "-delay", "12", "xc:blue", "frames.gif"], files).exitCode).toBe(0);

        const args = ["frames.gif", "-write", "mpr:seq", "-delete", "0-2", "mpr:seq[2,0]", "-format", "%s/%T;", "info:"];
        const result = runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "2/12;3/4;", stderr: "" });
    });

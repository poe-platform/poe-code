import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

    it.each([
        { operands: ["a.ppm", "-bogus", "b.ppm"], stdout: "a.ppm:1x1;", stderr: "identify: unrecognized option '-bogus'\n" },
        { operands: ["-bogus", "a.ppm"], stdout: "", stderr: "identify: unrecognized option '-bogus'\n" },
        { operands: ["a.ppm", "+bogus", "b.ppm"], stdout: "a.ppm:1x1;", stderr: "identify: unrecognized option '+bogus'\n" },
        { operands: ["+bogus", "a.ppm"], stdout: "", stderr: "identify: unrecognized option '+bogus'\n" },
        { operands: ["a.ppm", "miss.ppm", "b.ppm"], stdout: "a.ppm:1x1;b.ppm:2x1;", stderr: "identify: unable to open image 'miss.ppm': No such file or directory\n" },
        { operands: ["a.ppm", "b.ppm"], stdout: "a.ppm:1x1;b.ppm:2x1;", stderr: "" },
        { operands: ["miss.ppm", "a.ppm", "-bogus", "b.ppm"], stdout: "a.ppm:1x1;", stderr: "identify: unable to open image 'miss.ppm': No such file or directory\nidentify: unrecognized option '-bogus'\n" }
    ])(`stops at unknown options and continues after missing inputs (sync, $operands)`, async ({ operands, stdout, stderr }) => {
        const files = new Map([
            ["a.ppm", new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n")],
            ["b.ppm", new TextEncoder().encode("P3\n2 1\n255\n0 0 255 0 255 0\n")]
        ]);
        const args = ["-format", "%f:%wx%h;", ...operands];

        const result = runIdentifyCliSync(args, files);
        expect(result).toEqual({ exitCode: stderr ? 1 : 0, stdout, stderr });
    });

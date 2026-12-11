import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { args: ["xc:red", "-print", "OK", "null:"], stdout: "OK" },
        { args: ["-size", "2x1", "xc:red", "-size", "3x1", "xc:blue", "-print", "%s/%p/%n:%wx%h;", "null:"], stdout: "0/0/2:2x1;" },
        { args: ["-size", "2x1", "xc:red", "-size", "3x1", "xc:blue", "-format", "W%w;", "-write", "info:", "-print", "P%w;", "null:"], stdout: "W2;W3;P2;" },
        { args: ["-size", "2x1", "xc:red", "-size", "3x1", "xc:blue", "-format", "W%w;", "-print", "P%w;", "-write", "info:", "-reverse", "-print", "R%w;", "info:"], stdout: "P2;W2;W3;R3;W3;W2;" },
        { args: ["-size", "2x1", "xc:red", "-print", "%w;", "-resize", "1x1!", "-print", "%w;", "null:"], stdout: "2;1;" },
        { args: ["xc:red", "-print", "", "-format", "TXT", "info:"], stdout: "TXT" },
        { args: ["xc:red", "-print", "%%w\\n", "null:"], stdout: "%w\n" }
    ])(`sync: prints once at the current argument position: $args`, async ({ args, stdout }) => {

        const expected = { exitCode: 0, stdout, stderr: "" };
        {
            const result = runMagickCliSync(args, new Map());
            expect(result).toEqual(expected);
        }
    });

import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference pixels.

it.each([
    { first: "Off", second: "Deactivate", extract: true, png: false, expected: "000000ff" },
    { first: "Off", second: "Associate", extract: true, png: false, expected: "000000ff" },
    { first: "Off", second: "Deactivate", extract: true, png: true, expected: "000000ff" },
    { first: "Off", second: "Associate", extract: true, png: true, expected: "000000ff" },
    { first: "Off", second: "Deactivate", extract: false, png: false, expected: "506070ff" },
    { first: "On", second: "On", extract: false, png: false, expected: "50607070" },
    { first: "Off", second: "Off", extract: true, png: false, expected: "ffffffff" },
    { first: "Deactivate", second: "Off", extract: true, png: false, expected: "000000ff" },
    { first: "Deactivate", second: "Deactivate", extract: true, png: false, expected: "000000ff" },
])(`sync: Mean $first/$second, extract=$extract, png=$png`, async ({ first, second, extract, png, expected }) => {
    const argv = ["-respect-parentheses", "(", "xc:#80402020", "-alpha", first, ")", "(", "xc:#2080c0c0", "-alpha", second, ")",
        "-evaluate-sequence", "Mean", ...(extract ? ["-alpha", "Extract"] : []), "-depth", "8", png ? "PNG32:-" : "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(png ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
});

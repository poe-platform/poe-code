import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete RGBA8 output.
const cases = [
    { name: "associated alpha range", input: ["xc:#12345680"], operations: ["-alpha", "Associate", "-auto-level"], expected: "002549ff" },
    { name: "shared associated alpha range", input: ["xc:#12345680", "xc:#94ced340", "+append"], operations: ["-alpha", "Associate", "-auto-level"], expected: "002549ff3c5b5eff" },
    { name: "association alone", input: ["xc:#12345680"], operations: ["-alpha", "Associate"], expected: "091a2bff" },
    { name: "independent RGB ranges", input: ["xc:#12345680"], operations: ["-alpha", "Associate", "-channel", "RGB", "-auto-level", "+channel"], expected: "091a2bff" },
    { name: "alpha off", input: ["xc:#12345680"], operations: ["-alpha", "off", "-auto-level"], expected: "0080ffff" },
    { name: "active alpha range", input: ["xc:#12345680"], operations: ["-auto-level"], expected: "004f9eff" },
    { name: "off preserves already inactive associated alpha", input: ["xc:#12345680"], operations: ["-alpha", "Associate", "-alpha", "off", "-auto-level"], expected: "002549ff" },
    { name: "deactivation clears association", input: ["xc:#12345680"], operations: ["-alpha", "Associate", "-alpha", "Deactivate", "-auto-level"], expected: "0080ffff" },
    { name: "association without alpha", input: ["xc:#123456"], operations: ["-alpha", "Associate", "-auto-level"], expected: "0080ffff" },
];

    for (const format of ["rgba", "PNG32"] as const) {
        it.each(cases)(`sync, ${format}: auto-level uses $name`, async ({ input, operations, expected }) => {
            const argv = [...input, ...operations, "-depth", "8", `${format}:${"/out"}`];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const bytes = files.get("/out")!;
            expect(Buffer.from(format === "rgba" ? bytes : decodeImage(bytes).data).toString("hex")).toBe(expected);
        });
    }

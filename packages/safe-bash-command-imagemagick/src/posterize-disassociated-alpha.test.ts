import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: inactive alpha must not weight the dither palette lookup.

    for (const coder of ["rgba", "PNG32"]) it.each([
        { color: "124c9e40", operations: ["-alpha", "Disassociate"], hex: "80ffffff" },
        { color: "124c9e40", operations: ["-alpha", "Disassociate", "-dither", "FloydSteinberg"], hex: "80ffffff" },
        { color: "124c9e40", operations: ["-alpha", "Disassociate", "-dither", "Riemersma"], hex: "80ffffff" },
        { color: "124c9e40", operations: ["-alpha", "Disassociate", "-dither", "None"], hex: "80ffffff" },
        { color: "124c9e40", operations: ["-alpha", "Disassociate", "-clamp", "-dither", "FloydSteinberg"], hex: "80ffffff" },
        { color: "124c9e40", operations: ["-dither", "FloydSteinberg"], hex: "00000080" },
        { color: "124c9eff", operations: ["-alpha", "Disassociate", "-dither", "FloydSteinberg"], hex: "008080ff" },
        ...["Associate", "Deactivate", "Discrete"].flatMap(alpha => ["FloydSteinberg", "Riemersma"].map(dither => ({
            color: "124c9e40", operations: ["-alpha", alpha, "-dither", dither], hex: "000000ff"
        })))
    ])(`sync: ${coder} $color $operations`, async ({ color, operations, hex }) => {
        const argv = ["-seed", "42", `xc:#${color}`, ...operations, "-posterize", "3", "-depth", "8", `${coder}:-`];

        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes
            : typeof result.stdout === "string" ? Buffer.from(result.stdout) : Buffer.concat(chunks);
        expect(Buffer.from(coder === "PNG32" ? decodeImage(bytes).data : bytes).toString("hex")).toBe(hex);
    });

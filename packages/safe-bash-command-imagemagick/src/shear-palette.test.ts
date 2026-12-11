import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI metadata and complete RGB8 stream hashes.
const cases = [
    { name: "palette input", operations: [], metadata: "PseudoClass sRGB |3x3", hash: "d006a437bdb156512f25856b6114094597642b5b9ced5ac520ab49ac21d3534a" },
    { name: "zero shear", operations: ["-shear", "0"], metadata: "PseudoClass sRGB |3x3", hash: "d006a437bdb156512f25856b6114094597642b5b9ced5ac520ab49ac21d3534a" },
    { name: "nonzero shear", operations: ["-shear", "20x0"], metadata: "DirectClass sRGB |4x3", hash: "37736abe33e1358dbc40230af2bd52bcd2442e24cc5a1fc4a6966cf82a800120" },
    { name: "cycle after nonzero shear", operations: ["-shear", "20x0", "-cycle", "1"], metadata: "PseudoClass sRGB |4x3", hash: "ef9c138a318ad57975a2d30d03cd091a16c7fafc0d9e2ae6e0840bf1ea8999ef" }
];

    it.each(cases)(`sync: matches native palette class and pixels for $name`, async ({ operations, metadata, hash }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x3", "gradient:#103050-#d0b090", "-type", "Palette", ...operations,
            "-format", "%r|%wx%h", "-write", "info:/class", "-depth", "8", "rgb:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const rgb = files.get("/out")!;
        expect(createHash("sha256").update(rgb).digest("hex")).toBe(hash);
        const info = files.get("/class")!;
        expect(new TextDecoder().decode(info)).toBe(metadata);
    });

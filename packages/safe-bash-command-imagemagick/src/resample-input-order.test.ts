import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const pixels = Buffer.from("ff000000ff000000ffffee00991177245384", "hex");
const input = new Uint8Array([...new TextEncoder().encode("P6\n3 2\n255\n"), ...pixels]);
const keep = new TextEncoder().encode("KEEP");

    it.each([
        { placement: "before input", args: ["-resample", "72", "im.ppm"], valid: false },
        { placement: "before missing input", args: ["-resample", "72", "missing.ppm"], valid: false },
        { placement: "after delete", args: ["im.ppm", "+delete", "-resample", "72", "im.ppm"], valid: false },
        { placement: "density only", args: ["im.ppm", "-density", "72", "-filter", "point"], valid: true },
        { placement: "after input", args: ["im.ppm", "-density", "72", "-filter", "point", "-resample", "144"], valid: true },
    ])(`handles resample input order: $placement (sync)`, async ({ placement, args, valid }) => {
        const files = new Map([["im.ppm", input], ["out", keep]]);

        const argv = [...args, "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(argv, files);
        const output = files.get("out")!;
        // Legacy convert defers leading operators until it reads the input.
        const succeeds = valid || false;
        expect.soft(result.exitCode).toBe(succeeds ? 0 : 1);
        expect.soft(result.stdout).toBe("");
        if (!succeeds) {
            expect.soft(result.stderr).toContain("no images found for operation '-resample'");
            expect(output).toEqual(keep);
        } else {
            expect(result.stderr).toBe("");
            // Native ImageMagick 7.1.2-35 Q16-HDRI RGB8 controls.
            expect(output.length).toBe(placement === "after input" ? 72 : 18);
            expect(createHash("sha256").update(output).digest("hex")).toBe(placement === "after input"
                ? "d1ebfc840746c703e5a65cd3dcf470be292962aa8749d7395640e34c19af2298"
                : "6506f1e2b70ee28fae8fbae9489470c1ab444d3f9bd3182f235a0c2851188895");
        }
    });

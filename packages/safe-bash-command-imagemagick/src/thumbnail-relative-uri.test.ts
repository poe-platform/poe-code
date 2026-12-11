import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.from("P5\n3 2\n255\n\x01\x02\x03\x04\x05\x06");

// Path spelling verified against native ImageMagick.

    it.each([
        [".frame.pgm", "./.frame.pgm"],
        ["./plain.pgm", "././plain.pgm"],
        ["pgm:.frame.pgm", "./.frame.pgm"],
        ["plain.pgm", "./plain.pgm"],
        ["/plain.pgm", "file:///plain.pgm"]
    ])(`preserves native thumbnail URI spelling for %s (sync)`, async (path, uri) => {

        const files = new Map([[".frame.pgm", input], ["plain.pgm", input], ["./plain.pgm", input], ["/plain.pgm", input]]);
        const args = [path!, "-thumbnail", "2x2", "-format", "%[Thumb::URI]", "info:"];
        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stderr).toBe("");
        expect(stdout).toBe(uri);
    });

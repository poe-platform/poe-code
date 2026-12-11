import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI accepts these literal geometry spellings.

    it.each(["2x2+16+2", "2x2+16+2!", "2x2+16+2%", "2x2+16+2>", "2x2+16+", "2x2+16-2", "bad", "2x2+16+2>junk", "2x2+16+2+3"])(`matches native CLAHE geometry %s via sync`, async geometry => {
        const args = ["xc:#80562360", "xc:#40a0a0a0", "xc:#9070a0ea", "+append", "-set", "option:g", "2x2+16+2", "-clahe", geometry, "-depth", "8", "rgba:out"];
        const files = new Map([["out", Buffer.from("KEEP")]]);

        let result, stderr = "";
        {
            result = runConvertCliSync(args, files);
            stderr = result.stderr;
        }
        const invalid = ["bad", "2x2+16+2>junk", "2x2+16+2+3"].includes(geometry);
        expect(result.exitCode, stderr).toBe(invalid ? 1 : 0);
        if (invalid) expect(stderr).toContain("Invalid CLAHE geometry");
        else expect(stderr).toBe("");
        expect(Buffer.from(files.get("out")!).toString("hex"))
            .toBe(invalid ? "4b454550" : "9b6e3a60b2ffffa0cface0ea");
    });

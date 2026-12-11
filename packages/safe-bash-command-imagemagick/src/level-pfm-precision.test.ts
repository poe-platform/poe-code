import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it(`matches native Q16-HDRI level float32 samples (sync)`, async () => {
        const input = Buffer.from("50660a3320320a312e300abe8000003e0000003fc000003dcccccd3f00068e3f7ff972", "hex");
        const files = new Map([["/in.pfm", input]]);

        const argv = ["/in.pfm", "-level", "10%,90%", "/out.pfm"];
        const result = runConvertCliSync(argv, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("/out.pfm")!;
        // ImageMagick 7.1.2-35 Q16-HDRI: compare stored floats, not an 8-bit preview.
        expect(Buffer.from(output).toString("hex")).toBe("50660a3320320a312e300a000000003d0000003f800000000000003f0008323f800000");
    });

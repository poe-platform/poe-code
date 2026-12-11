import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const low = "d02030302050e000d0203030608040f01122330080808070808080e090102080";

// ImageMagick 7.1.2-35 Q16-HDRI reference output.
const cases = [
    { name: "CMYK to sRGB", operations: ["-colorspace", "CMYK", "-sort-pixels", "-colorspace", "sRGB"], expected: "608040f02050e000d0203030d020303080808070808080e01122330090102080" },
    { name: "sRGB sorting control", operations: ["-colorspace", "sRGB", "-sort-pixels", "-colorspace", "sRGB"], expected: "d0203030d02030302050e000608040f0112233009010208080808070808080e0" },
    { name: "CMYK black", operations: ["-colorspace", "CMYK", "-sort-pixels", "-channel", "K", "-separate"], expected: "7f7f7fff1f1f1fff2f2f2fff2f2f2fff7f7f7fff7f7f7fffccccccff6f6f6fff" },
    { name: "CMYK alpha", operations: ["-colorspace", "CMYK", "-sort-pixels", "-channel", "A", "-separate"], expected: "f0f0f0ff000000ff303030ff303030ff707070ffe0e0e0ff000000ff808080ff" },
    { name: "unsorted conversion control", operations: ["-colorspace", "CMYK", "-colorspace", "sRGB"], expected: low }
];

    for (const { name, operations, expected } of cases) {
        it(`sync: sorts and copies ${name} with inks and alpha together`, async () => {
            const header = "P7\nWIDTH 4\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n";
            const input = Uint8Array.from([...new TextEncoder().encode(header), ...Buffer.from(low, "hex")]);
            const files = new Map([["in.pam", input], ["out", new TextEncoder().encode("KEEP")]]);

            const argv = ["in.pam", ...operations, "-depth", "8", "-endian", "MSB", "rgba:out"];

            const stderr = "";
            const result = runConvertCliSync(argv, files);
            expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
            const output = files.get("out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }

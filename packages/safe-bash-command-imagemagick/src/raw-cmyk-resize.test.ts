import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const inks = Buffer.from("0a14283c28496b91526c8033a7722431a912903012492786", "hex");
const pam = Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE CMYK\nENDHDR\n"), inks]);

// ImageMagick 7.1.2-35 Q16-HDRI, exported as raw CMYK8.

    it.each([
        { operation: [], expected: "0a14283c28496b91526c8033a7722431a912903012492786" },
        { operation: ["-scale", "200%"], expected: "0a14283c0a14283c28496b9128496b91526c8033526c80330a14283c0a14283c28496b9128496b91526c8033526c8033a7722431a7722431a9129030a91290301249278612492786a7722431a7722431a9129030a91290301249278612492786" },
        { operation: ["-resize", "2x1!"], expected: "6238474546496861" },
        { operation: ["-liquid-rescale", "2x2!"], expected: "11243e6046647e5ab34d512a462f5368" },
        { operation: ["-thumbnail", "2x1!"] },
        { operation: ["-units", "PixelsPerInch", "-density", "72", "-resample", "144"] },
        { operation: ["-adaptive-resize", "2x1!"] },
    ])(`sync: preserves raw CMYK inks through $operation`, async ({ operation, expected }) => {
        const outputs: string[] = [];
        for (const format of ["cmyk", "pam"]) {

            const files = new Map<string, Buffer>([["/in", format === "cmyk" ? inks : pam]]);

            const args = ["-size", "3x2", "-depth", "8", `${format}:/in`, ...operation, "-depth", "8", "cmyk:/out"];

            const result = runMagickCliSync(args, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const actual = files.get("/out")!;
            outputs.push(Buffer.from(actual).toString("hex"));
            if (expected !== undefined) expect(outputs.at(-1), format).toBe(expected);
        }
        expect(outputs[0]).toBe(outputs[1]);
    });

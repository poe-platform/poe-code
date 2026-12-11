import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { input: "gradient:#123456789abc-#abcdef012345", depth: undefined, hex: "123456789abcabcdef012345" },
        { input: "gradient:#123456789abc-#abcdef012345", depth: "8", hex: "12569aabee23" },
        { input: "xc:#123456789abc", depth: undefined, hex: "123456789abc123456789abc" }
    ])(`sync: uses native PAM sample depth for $input at depth $depth`, async ({ input, depth, hex }) => {
        const argv = ["-size", "2x1", ...(depth ? ["-depth", depth] : []), input, "out.pam"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const bytes = files.get("out.pam")!;
        const header = new TextEncoder().encode(`P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL ${depth === "8" ? 255 : 65535}\nTUPLTYPE RGB\nENDHDR\n`);
        expect(bytes.slice(0, header.length)).toEqual(header);
        expect(Buffer.from(bytes.slice(header.length)).toString("hex")).toBe(hex);
    });
    it.each([undefined, "16"])(`sync: reports native gradient depth with -depth %s`, async depth => {
        const argv = ["-size", depth ? "2x1" : "3x1", ...(depth ? ["-depth", depth] : []),
            depth ? "gradient:#123456789abc-#abcdef012345" : "gradient:black-white", "-format", "%z", "info:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("16");
    });

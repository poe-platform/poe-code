import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

{

    async function convert(argv: string[], input?: Uint8Array) {
        const files = new Map<string, Uint8Array>();

        if (input) {
            files.set("in.pam", input);

        }

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result, stderr).toMatchObject({ exitCode: 0, ...({ stderr: "" }) });
        expect(stderr).toBe("");
        return Buffer.from(files.get("out")!).toString("hex");
    }

    // Native ImageMagick 7.1.2-35 Q16-HDRI samples, including no-op and zero-alpha controls.
    it.each([
        ["0000ffff00000001", false, "0000ffff00000001"],
        ["0000ffff00000001", true, "0000ffff00000001"],
        ["0000ffff00000002", true, "0000ffff00000002"],
        ["123456789abc8000", true, "123456789abc8000"],
        ["123456789abcffff", true, "123456789abcffff"],
        ["0000ffff00000000", true, "ffffffffffff0000"],
    ] as const)(`sync: alpha background retains %s (apply=%s)`, async (pixel, apply, expected) => {
        expect(await convert([`xc:#${pixel}`, "-background", "white", ...(apply ? ["-alpha", "background"] : []),
            "-depth", "16", "-endian", "MSB", "rgba:out"])).toBe(expected);
    });

    it.each([false, true])(`sync: alpha background preserves five PAM palette entries (evaluate=%s)`, async evaluate => {
        const pixels = "0000ffff000000000000ffff000000010000ffff00000002123456789abc8000123456789abcffff";
        const input = Buffer.concat([Buffer.from("P7\nWIDTH 5\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), Buffer.from(pixels, "hex")]);
        const output = await convert(["in.pam", ...(evaluate ? ["-channel", "RGBA", "-evaluate", "Add", "0", "+channel"] : []),
            "-background", "white", "-alpha", "background", "-unique-colors", "-depth", "16", "-endian", "MSB", "rgba:out"], input);
        const samples = Array.from({ length: output.length / 16 }, (_, index) => output.slice(index * 16, (index + 1) * 16));
        expect(samples.sort()).toEqual(["ffffffffffff0000", "0000ffff00000001", "0000ffff00000002", "123456789abc8000", "123456789abcffff"].sort());
    });

}

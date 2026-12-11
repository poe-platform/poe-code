import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Uint8Array.from([
    ...new TextEncoder().encode("P7\nWIDTH 3\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
    ...Buffer.from("4080c0207020906020607040", "hex"),
]);

// Modern magick requires an image at the operator; legacy convert queues it.
// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA controls.
const operations = [
    ["-auto-gamma", "64a0d23e923ead833e839264"],
    ["-auto-level", "3399ff008000b36600668033"],
];

    for (const placement of ["before input", "after delete", "empty group", "after input"] as const) {
        it.each(operations)(`sync: %s ${placement} preserves output or produces native pixels`, async (option, pixels) => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["/in.pam", input], ["/out", original]]);

            const argv = placement === "after input" ? ["/in.pam", option, "-depth", "8", "rgba:/out"]
                : placement === "empty group" ? ["/in.pam", "(", option, "/in.pam", ")", "-depth", "8", "rgba:/out"]
                : [...(placement === "after delete" ? ["/in.pam", "+delete"] : []), option, "/in.pam", "-depth", "8", "rgba:/out"];

            const result = runMagickCliSync(argv, files);
            const output = files.get("/out")!;
            expect.soft(result.stdout).toBe("");
            if (placement === "after input") {
                expect(result.exitCode, result.stderr).toBe(0);
                expect(result.stderr).toBe("");
                expect(Buffer.from(output).toString("hex")).toBe(pixels);
            } else {
                expect.soft(result.exitCode).toBe(1);
                expect.soft(result.stderr).toContain(`no images found for operation '${option}'`);
                expect.soft(output).toEqual(original);
            }
        });
    }

import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16 montage output, plus the passing convert control.

    for (const destination of ["-", "/out"] as const) {
        it.each([
            { options: [], hex: "ffff00000000" },
            { options: ["-depth", "8"], hex: "ff0000" },
            { options: ["-depth", "16"], hex: "ffff00000000" },
            { options: ["-depth", "8", "+depth"], hex: "ffff00000000" }
        ])(`sync ${destination}: montage depth $options`, async ({ options, hex }) => {
            for (const coder of ["rgb", "png"] as const) {
                const args = ["montage", "xc:red", "-tile", "1x1", "-geometry", "+0+0", ...options, `${coder}:${destination}`];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(args, files);
                expect(result.stderr).toBe("");
                expect(result.exitCode).toBe(0);
                const output = destination === "-"
                    ? "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array()
                    : files.get(destination)!;
                if (coder === "rgb") expect(Buffer.from(output).toString("hex")).toBe(hex);
                else expect(decodeImage(output)).toMatchObject({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) });
            }
        });
    }

it("preserves explicit 8-bit convert output", () => {
    const result = runMagickCliSync(["xc:red", "-depth", "8", "rgb:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("ff0000");
});

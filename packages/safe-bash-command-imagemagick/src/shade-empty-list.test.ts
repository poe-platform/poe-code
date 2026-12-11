import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["before input", ["-shade", "30x45", "/in.ppm"], false],
        ["empty parentheses", ["/in.ppm", "(", "-shade", "30x45", "/in.ppm", ")"], false],
        ["after deletion", ["/in.ppm", "+delete", "-shade", "30x45", "/in.ppm"], false],
        ["after input", ["/in.ppm", "-shade", "30x45"], true],
        ["on a clone", ["/in.ppm", "(", "+clone", "-shade", "30x45", "-write", "/clone.ppm", "+delete", ")"], true],
    ] as const)(`sync: shade %s`, async (name, operands, succeeds) => {
        const input = new Uint8Array(Buffer.concat([Buffer.from("P6\n3 2\n255\n"), Buffer.from("ff000000ff000000ff40a0209020a0101220", "hex")]));
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.ppm", input], ["/out.ppm", destination]]);

        const args = [...operands, "/out.ppm"];

        const result = runMagickCliSync(args, files);
        const output = files.get("/out.ppm")!;
        expect(result.exitCode).toBe(succeeds ? 0 : 1);
        if (!succeeds) {
            expect(result.stderr).toContain("no images found for operation '-shade'");
            expect(output).toEqual(destination);
        } else if (name === "on a clone") {
            expect(decodeImage(output).data).toEqual(decodeImage(input).data);
            const clone = files.get("/clone.ppm")!;
            expect(decodeImage(clone).data).not.toEqual(decodeImage(input).data);
        } else {
            expect(decodeImage(output).data).not.toEqual(decodeImage(input).data);
        }
    });

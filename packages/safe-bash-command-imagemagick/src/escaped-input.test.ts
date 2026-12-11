import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const name of ["input.png", "-input.png", "-exit", "--"]) {
        for (const operation of ["missing-output", "resize", "control", "repeated", "prior-effects", "literal-output"] as const) {
            it(`sync: -- escapes one ${name} input (${operation})`, async () => {
                const input = await sharp(new Uint8Array(8 * 6 * 4).fill(255), { raw: { width: 8, height: 6, channels: 4 } }).png().toBuffer();
                const sentinel = new TextEncoder().encode("preserve existing output");
                const outputName = operation === "literal-output" ? "-strip" : "result.png";
                const files = new Map([[name, input], [outputName, sentinel]]);

                const fails = operation === "missing-output" || operation === "prior-effects";
                const args = [...(operation === "missing-output" && name === "input.png" ? [] : ["--"]), name,
                    ...(operation === "prior-effects" ? ["-write", "copy.png", "-print", "prior output"] : []),
                    ...(fails ? ["--"] : operation === "resize" ? ["-resize", "50%"] : operation === "repeated" ? ["--", name, "-delete", "1", "-resize", "50%"] : []),
                    outputName];

                const result = runMagickCliSync(args, files);
                const read = async (path: string) => files.get(path);
                expect(result.exitCode).toBe(fails ? 11 : 0);
                expect(result.stdout).toBe(operation === "prior-effects" ? "prior output" : "");
                if (fails) {
                    expect(result.stderr).toContain("missing argument '--'");
                    expect(await read(outputName)).toEqual(sentinel);
                } else {
                    expect(result.stderr).toBe("");
                    const image = decodeImage((await read(outputName))!);
                    expect([image.width, image.height]).toEqual(["control", "literal-output"].includes(operation) ? [8, 6] : [4, 3]);
                    if (["control", "literal-output"].includes(operation)) expect(image.data).toEqual(decodeImage(input).data);
                }
                expect(await read(name)).toEqual(input);
                if (operation === "prior-effects") expect(decodeImage((await read("copy.png"))!).data).toEqual(decodeImage(input).data);
            });
        }
    }

import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35: +monochrome preserves pixels, including prior conversion.

    it.each([
        { input: ["xc:#204080", "+monochrome"], expected: "204080ff" },
        { input: ["xc:#303030", "xc:#404040", "+append", "+monochrome"], expected: "303030ff404040ff" },
        { input: ["xc:#204080", "-monochrome", "+monochrome"], expected: "000000ff" },
        { input: ["xc:#204080"], expected: "204080ff" },
        { input: ["xc:#204080", "-monochrome"], expected: "000000ff" },
        { input: ["+monochrome", "xc:#204080"], expected: "204080ff" },
        { input: ["xc:#204080", "+monochrome", "-monochrome"], expected: "000000ff" },
        { input: ["xc:#20408080", "+monochrome", "+monochrome"], expected: "20408080" }
    ])(`sync: $input`, async ({ input, expected }) => {
        const argv = [...input, "-depth", "8", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
        expect(output.toString("hex")).toBe(expected);
    });

    it(`accepts +monochrome in mogrify (sync)`, async () => {
        const files = new Map<string, Uint8Array>();

        const input = files;
        expect((await runMagickCli(["xc:#204080", "/input.png"], input)).exitCode).toBe(0);
        const argv = ["mogrify", "+monochrome", "/input.png"];
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, result.stderr).toBe(0);
        const image = decodeImage(files.get("/input.png")!);
        expect([...image.data]).toEqual([32, 64, 128, 255]);
    });

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: the operator requires an image already on the stack.

    it.each([
        { name: "before the first image", operands: ["-blue-shift", "1.5", "xc:#4080a080"], exitCode: 1, hex: "4b454550" },
        { name: "after deleting the last image", operands: ["xc:red", "+delete", "-blue-shift", "1.5", "xc:#4080a080"], exitCode: 1, hex: "4b454550" },
        { name: "after the image", operands: ["xc:#4080a080", "-blue-shift", "1.5"], exitCode: 0, hex: "a0b0b880" },
    ])(`sync: blue-shift $name`, async ({ operands, exitCode, hex }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["out.raw", original]]);

        const argv = ["-define", "filename:literal=true", ...operands, "-depth", "8", "rgba:out.raw"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode, result.stderr).toBe(exitCode);
        expect.soft(result.stdout).toBe("");
        if (exitCode) expect.soft(result.stderr).toContain("no images found for operation '-blue-shift'");
        else expect.soft(result.stderr).toBe("");
        const output = files.get("out.raw")!;
        expect.soft(Buffer.from(output).toString("hex")).toBe(hex);
    });

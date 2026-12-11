import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects empty current lists at -modulate.

    it.each([
        ["before input", ["-modulate", "80", "xc:red"]],
        ["after deletion", ["xc:blue", "-delete", "0", "-modulate", "80", "xc:red"]],
        ["empty group", ["xc:blue", "(", "-modulate", "80", "xc:red", ")"]],
        ["active image", ["xc:red", "-modulate", "80"]],
    ] as const)(`sync: modulate with %s`, async (location, input) => {
        const argv = [...input, "-depth", "8", "rgb:-"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        const output = Buffer.from(result.stdoutBytes ?? result.stdout);
        if (location === "active image") {
            expect(result.exitCode).toBe(0);
            expect(output.toString("hex")).toBe("cc0000");
        } else {
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("no images found for operation '-modulate'");
            expect(output.length).toBe(0);
        }
    });

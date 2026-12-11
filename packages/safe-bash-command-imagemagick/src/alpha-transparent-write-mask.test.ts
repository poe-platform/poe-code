import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI preserves existing alpha under black mask pixels.

    it.each([
        { name: "enabled alpha", color: "804020", before: ["-alpha", "On"], alpha: "ff" },
        { name: "partial alpha", color: "80402060", before: [], alpha: "60" },
        { name: "RGB input", color: "804020", before: [], alpha: "00" },
        { name: "disabled alpha", color: "804020ff", before: ["-alpha", "Off"], alpha: "00" },
    ])(`sync: transparent honors $name`, async ({ color, before, alpha }) => {
        const mask = Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([0, 255, 255])]);
        const argv = ["-size", "3x1", `xc:#${color}`, ...before, "-write-mask", "mask.pgm",
            "-alpha", "Transparent", "+write-mask", "-depth", "8", "rgba:out"];
        const files = new Map([["out", Buffer.from("KEEP")], ["mask.pgm", mask]]);

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(`804020${alpha}8040200080402000`);
    });

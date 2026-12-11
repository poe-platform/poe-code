import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    // ImageMagick 7.1.2-35 Q16-HDRI: exact raw RGBA destination bytes.
    it.each([
        ["1:2", "7fa9dc9fbf5f5f5f"],
        ["50%+1+2+3", "7f562360405f5f5f"],
        ["1.2.3", "7fa9dc9fbf5f5f5f"],
        ["5 0%", "7fa9dc9fbf5f5f5f"],
        ["-", "7fa9dc9fbf5f5f5f"],
        ["%", "7fa9dc9fbf5f5f5f"],
        ["0x", "7fa9dc9fbf5f5f5f"],
        ["bad", "4b454550"],
        ["50%", "7f562360405f5f5f"],
        ["0", "7fa9dc9fbf5f5f5f"],
    ])(`sync: matches native solarize geometry %j and destination bytes`, async (geometry, expected) => {
        const original = Buffer.from("KEEP");
        const files = new Map<string, Uint8Array>([["/out", original]]);

        const argv = ["xc:#80562360", "xc:#40a0a0a0", "+append", "-solarize", geometry!, "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(geometry === "bad" ? 1 : 0);
        const diagnostic = result.stderr;
        if (geometry === "bad") expect(diagnostic).toContain("invalid argument '-solarize' 'bad'");
        else expect(diagnostic).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

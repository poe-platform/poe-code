import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including both region and alpha controls.

    it.each([
        { operations: ["-region", "2x1+1+0", "-cycle", "1"], expected: "831e5affa010100020a0400020a040ff0a1478ff603020ff831e5aff640a0aff" },
        { operations: ["-region", "2x1+1+0", "-cycle", "1", "+region"], expected: "831e5affa01010ff20a040ff20a040ff0a1478ff603020ff831e5aff640a0aff" },
        { operations: ["-alpha", "opaque", "-region", "2x1+1+0", "-cycle", "1"], expected: "d03090ff1020c000a010100020a040ff1020c0ff603020ffd03090ffa01010ff" },
        { operations: ["-cycle", "1"], expected: "603020ffa01010ff20a040ff2070b0ffd03090ff20a040ff603020ff1020c0ff" },
    ])(`sync: matches native first palette cycle for $operations`, async ({ operations, expected }) => {
        const input = Buffer.from("d03090802070b0ff603020ff20a040ff1020c080603020ffd0309080a0101080", "hex");
        const files = new Map<string, Uint8Array>([["/in.raw", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["-size", "4x2", "-depth", "8", "rgba:/in.raw", ...operations, "-depth", "8", "rgba:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

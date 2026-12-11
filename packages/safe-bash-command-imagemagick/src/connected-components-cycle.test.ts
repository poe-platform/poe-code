import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

{

    async function run(options: string[], input = ["xc:#173e59", "xc:#b56829", "+append"]) {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = [...input, "-connected-components", "4", ...options];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        return { files, filesystem, stdout: result.stdout };
    }

    // ImageMagick 7.1.2-35 Q16-HDRI: these labels differ only below 8-bit precision.
    it.each([
        { operations: [], expected: "000000000000000100010001" },
        { operations: ["-cycle", "1"], expected: "000100010001000000000000" },
        { operations: ["-cycle", "-1"], expected: "000100010001000000000000" },
        { operations: ["-cycle", "2"], expected: "000000000000000100010001" },
        { operations: ["-cycle", "1", "-cycle", "-1"], expected: "000000000000000100010001" },
        { operations: ["-flop", "-cycle", "1"], expected: "000000000000000100010001" },
    ])(`sync: preserves component labels through $operations`, async ({ operations, expected }) => {
        const { files } = await run([...operations, "-depth", "16", "-endian", "MSB", "rgb:/out"]);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });

    it(`sync: cycles more than 256 labels across raster chunks`, async () => {
        const { files } = await run(["-cycle", "257", "-depth", "16", "-endian", "MSB", "rgb:/out"], ["-size", "1031x1", "gradient:black-white"]);
        const bytes = files.get("/out")!;
        const expected = Buffer.alloc(1031 * 6);
        for (let pixel = 0; pixel < 1031; pixel++) for (let channel = 0; channel < 3; channel++) expected.writeUInt16BE((pixel + 257) % 1031, pixel * 6 + channel * 2);
        expect(Buffer.from(bytes)).toEqual(expected);
    });

    it(`sync: reports an indexed component-label image`, async () => {
        const { stdout } = await run(["-format", "%r %k", "info:"]);
        expect(stdout).toBe("PseudoClass sRGB  2");
    });

}

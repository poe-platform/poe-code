import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const high = "753075307530ffff752e752e752e80e8752f752f752f9c40";
const sortedHigh = "752e752e752e80e8752f752f752f9c40753075307530ffff";
const low = "d02030302050e000d0203030608040f01122330080808070808080e090102080";
const sortedLow = "d0203030d02030302050e000608040f0112233009010208080808070808080e0";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes, including arithmetic controls.
const cases = [
    { name: "fractional 16-bit", depth: 16, operations: ["-intensity", "Average", "-evaluate", "Divide", "257", "-sort-pixels", "-evaluate", "Multiply", "257"], expected: sortedHigh },
    { name: "16-bit identity", depth: 16, operations: ["-intensity", "Average", "-evaluate", "Divide", "1", "-sort-pixels", "-evaluate", "Multiply", "1"], expected: sortedHigh },
    { name: "arithmetic without sorting", depth: 16, operations: ["-intensity", "Average", "-evaluate", "Divide", "257", "-evaluate", "Multiply", "257"], expected: high },
    { name: "above range", depth: 8, operations: ["-evaluate", "Multiply", "3", "-sort-pixels", "-evaluate", "Divide", "3"], expected: sortedLow },
    { name: "fractional 8-bit", depth: 8, operations: ["-evaluate", "Divide", "7", "-sort-pixels", "-evaluate", "Multiply", "7"], expected: sortedLow },
    { name: "negative samples", depth: 8, operations: ["-evaluate", "Subtract", "30%", "-sort-pixels", "-evaluate", "Add", "30%"], expected: sortedLow },
    { name: "unscaled", depth: 8, operations: ["-sort-pixels"], expected: sortedLow }
];

    for (const { name, depth, operations, expected } of cases) {
        it(`sync: sorts and copies ${name} without losing working samples`, async () => {
            const header = `P7\nWIDTH ${depth === 16 ? 3 : 4}\nHEIGHT ${depth === 16 ? 1 : 2}\nDEPTH 4\nMAXVAL ${depth === 16 ? 65535 : 255}\nTUPLTYPE RGB_ALPHA\nENDHDR\n`;
            const input = Uint8Array.from([...new TextEncoder().encode(header), ...Buffer.from(depth === 16 ? high : low, "hex")]);
            const files = new Map([["in.pam", input], ["out", new TextEncoder().encode("KEEP")]]);

            const argv = ["in.pam", ...operations, "-depth", String(depth), "-endian", "MSB", "rgba:out"];

            const stderr = "";
            const result = runConvertCliSync(argv, files);
            expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
            const output = files.get("out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }

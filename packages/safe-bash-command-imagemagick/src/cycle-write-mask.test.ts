import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: the first cycle clips palette conversion before disabling alpha.

    it.each([
        { colors: ["#ffeedd80", "#01030560", "#102040ff"], operations: ["-write-mask", "/mask.pgm", "-cycle", "0", "+write-mask"], expected: "ffeeddff000102ff102040ff" },
        { colors: ["#ffeedd80", "#01030560", "#102040ff"], operations: ["-write-mask", "/mask.pgm", "-cycle", "1", "+write-mask"], expected: "010305ff000102ff102040ff" },
        { colors: ["#ffeedd80", "#01030560", "#102040ff"], operations: ["-write-mask", "/mask.pgm", "-cycle", "2", "+write-mask"], expected: "102040ff000102ff102040ff" },
        { colors: ["#ffeedd80", "#01030560", "#102040ff"], operations: ["-cycle", "1"], expected: "010305ff102040ffffeeddff" },
        { colors: ["white", "black", "gray"], operations: ["-write-mask", "/mask.pgm", "-cycle", "1", "+write-mask"], expected: "000000ff000000ff7e7e7eff" },
    ])(`sync: matches native first masked palette cycle for $colors $operations`, async ({ colors, operations, expected }) => {
        const mask = Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([0, 255, 255])]);
        const files = new Map<string, Uint8Array>([["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = [...colors.map(color => `xc:${color}`), "+append", ...operations, "-depth", "8", "rgba:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

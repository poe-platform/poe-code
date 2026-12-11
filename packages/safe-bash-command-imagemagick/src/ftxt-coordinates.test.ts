import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operand of ["ftxt:/pixels.dat", "ftxt:-"]) it.each([
        { size: "2x1", options: [], records: "0,0:65535,0,0\n1,0:0,0,65535\n", expected: "ff0000ff0000ffff" },
        { size: "2x1", options: [], records: "1,0:0,0,65535\n0,0:65535,0,0\n", expected: "ff0000ff0000ffff" },
        { size: "2x2", options: [], records: "1,1:65535,65535,65535\n0,0:65535,0,0\n0,1:0,0,65535\n1,0:0,65535,0", expected: ["ff0000ff", "00ff00ff", "0000ffff", "ffffffff"].join("") },
        { size: "2x1", options: ["-define", "ftxt:format=\\y/\\x=\\c\\n", "-define", "ftxt:hasalpha=true"], records: "0/1=0,0,65535,65535\n0/0=65535,0,0,32896\n", expected: "ff0000800000ffff" },
        { size: "2x1", options: ["-define", "ftxt:format=\\c\\n"], records: "65535,0,0\n0,0,65535\n", expected: "ff0000ff0000ffff" },
    ])(`places FTXT records by coordinates (sync, ${operand}): $size $records`, async ({ size, options, records, expected }) => {
        const input = new TextEncoder().encode(records), files = new Map([["/pixels.dat", input]]);

        const args = ["-size", size, ...options, operand, "-depth", "8", "rgba:-"];
        {
            const result = runConvertCliSync(args, files, input);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
        }
    });

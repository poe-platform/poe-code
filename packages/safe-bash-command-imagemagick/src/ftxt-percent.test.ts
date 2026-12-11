import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operand of ["ftxt:/pixels.dat", "ftxt:-"]) it.each([
        { records: "0,0:100%,0%,0%\n1,0:0%,0%,100%\n", absolute: "0,0:65535,0,0\n1,0:0,0,65535\n", expected: "ff0000ff0000ffff" },
        { records: "0,0:50%,16384,75%\n1,0:12.5%,0,100%", absolute: "0,0:32768,16384,49151\n1,0:8192,0,65535", expected: "8040bfff2000ffff" },
    ])(`decodes percentage and absolute FTXT samples identically (sync, ${operand}): $records`, async ({ records, absolute, expected }) => {
        for (const text of [absolute, records]) {
            const input = new TextEncoder().encode(text), files = new Map([["/pixels.dat", input]]);

            const args = ["-size", "2x1", operand, "-depth", "8", "rgba:-"];
            {
                const result = runConvertCliSync(args, files, input);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
            }
        }
    });

import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operation of ["read", "write"]) it.each([
        { options: [], separator: "," },
        { options: ["-define", "ftxt:chsep=;"], separator: ";" },
        { options: ["-define", "ftxt:chsep=|"], separator: "|" },
        { options: ["-define", "ftxt:chsep=="], separator: "=" },
        { options: ["-define", "ftxt:chsep=X"], separator: "X" },
        { options: ["-define", "ftxt:chsep=;ignored"], separator: ";" },
        { options: ["-define", "ftxt:chsep=;", "+define", "ftxt:chsep"], separator: "," },
    ])(`sync: ${operation} FTXT with $options`, async ({ options, separator }) => {
        const ppm = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);
        const input = Buffer.from(`0,0:${[65535, 0, 0].join(separator)}\n1,0:${[0, 0, 65535].join(separator)}\n`);
        const files = new Map([["/in.ppm", ppm], ["/pixels.dat", input]]);

        const cases = [
            { args: ["/in.ppm", ...options, "ftxt:-"], expected: `0,0:${[2570, 5140, 7710].join(separator)}\n1,0:${[23130, 28270, 33410].join(separator)}\n` },
            { args: ["/in.ppm", ...options, "-define", "ftxt:format=\\x/\\y=\\c\\n", "ftxt:/out.dat"], expected: `0/0=${[2570, 5140, 7710].join(separator)}\n1/0=${[23130, 28270, 33410].join(separator)}\n` },
            { args: ["-size", "2x1", ...options, "ftxt:/pixels.dat", "-depth", "8", "rgba:/out"] },
            { args: ["-size", "2x1", ...options, "ftxt:-", "-depth", "8", "rgba:/out"] },
        ];
        for (const { args, expected } of operation === "write" ? cases.slice(0, 2) : cases.slice(2)) {
            let stdout: string;
            {
                const result = runConvertCliSync(args, files, input);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                stdout = result.stdout;
            }
            const target = args.at(-1)!;
            if (target === "ftxt:-") expect(stdout).toBe(expected);
            else {
                expect(stdout).toBe("");
                const path = target.slice(target.indexOf(":") + 1);
                const bytes = files.get(path)!;
                expect(Buffer.from(bytes).toString(expected === undefined ? "hex" : "utf8")).toBe(expected ?? "ff0000ff0000ffff");
            }
        }
    });

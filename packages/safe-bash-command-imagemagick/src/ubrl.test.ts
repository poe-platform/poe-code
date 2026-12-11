import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const bitmap = new TextEncoder().encode("P1\n3 5\n1 0 0\n0 1 0\n0 0 1\n1 0 0\n0 1 1\n");
const header = "57696474683a20340a4865696768743a20350a0a";
const metadata = "5469746c653a2053616d706c650a583a20310a593a20320a";
const cases = [
    ...["UBRL", "UBRL6"].flatMap(coder => {
        const hex = header + (coder === "UBRL" ? "e2a0a1e2a0840ae2a088e2a0810a" : "e2a0a1e2a0840ae2a081e2a0800a");
        return [
            { target: `${coder}:-`, options: [], hex },
            { target: `${coder}:/out.bin`, options: ["-set", "label", "Sample", "-repage", "9x8+1+2"], hex: metadata + hex },
            { target: `/out.${coder.toLowerCase()}`, options: [], hex }
        ];
    }),
    { target: "pbm:-", options: [], hex: "50340a3320350a8040208060" }
];

    for (const write of [false, true]) {
        it.each(cases)(`writes native braille bytes and destinations (sync, write=${write}): $target`, async ({ target, options, hex }) => {
            const files = new Map([["/in.ppm", bitmap]]);

            const args = ["/in.ppm", ...options, ...(write ? ["-write", target, "null:"] : [target])];

            const result = runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const stdout = Buffer.from(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
            const targetPath = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;

            if (targetPath === "-") expect(stdout.toString("hex")).toBe(hex);
            else {
                expect(stdout.length).toBe(0);
                expect(Buffer.from(files.get(targetPath)!).toString("hex")).toBe(hex);
            }
            const names = [...files.keys()];
            expect(names.sort()).toEqual(["/in.ppm", ...(targetPath === "-" ? [] : [targetPath])].sort());
        });
    }

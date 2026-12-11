import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runMagickCliSync } from "./index.js";

const references: Record<string, string> = {
  "xc:cmyk(10%,20%,30%,40%) -depth 4 pgm:-": "50350a3120310a31350a03",
  "xc:#4682b4 -colorspace HSL -depth 4 pgm:-": "50350a3120310a31350a07",
  "xc:#4682b4 -colorspace Lab -depth 4 pgm:-": "50350a3120310a31350a07",
  "xc:#4682b4 -colorspace XYZ -depth 4 pgm:-": "50350a3120310a31350a03",
  "xc:#4682b4 -depth 4 pgm:-": "50350a3120310a31350a07",
  "xc:#4682b4 -colorspace RGB -depth 4 pgm:-": "50350a3120310a31350a03",
  "xc:#4682b4 -colorspace HSL -colorspace sRGB -depth 4 pgm:-": "50350a3120310a31350a07",
  "xc:cmyk(10%,20%,30%,40%) -depth 4 -compress none pgm:-": "50320a3120310a3235350a35300a",
  "xc:#4682b4 -colorspace HSL -depth 4 -compress none pgm:-": "50320a3120310a3235350a3132360a",
  "xc:#4682b4 -colorspace Lab -depth 4 -compress none pgm:-": "50320a3120310a3235350a3132310a",
  "xc:#4682b4 -colorspace XYZ -depth 4 -compress none pgm:-": "50320a3120310a3235350a35360a",
  "xc:#4682b4 -depth 4 -compress none pgm:-": "50320a3120310a3235350a3132350a",
  "xc:#4682b4 -colorspace RGB -depth 4 -compress none pgm:-": "50320a3120310a3235350a34390a",
  "xc:#4682b4 -colorspace HSL -colorspace sRGB -depth 4 -compress none pgm:-": "50320a3120310a3235350a3132350a",
  "xc:cmyk(10%,20%,30%,40%) -depth 16 pgm:-": "50350a3120310a36353533350a2f9a",
  "xc:#4682b4 -colorspace HSL -depth 16 pgm:-": "50350a3120310a36353533350a78f5",
  "xc:#4682b4 -colorspace Lab -depth 16 pgm:-": "50350a3120310a36353533350a7c16",
  "xc:#4682b4 -colorspace XYZ -depth 16 pgm:-": "50350a3120310a36353533350a3861",
  "xc:#4682b4 -depth 16 pgm:-": "50350a3120310a36353533350a7952",
  "xc:#4682b4 -colorspace RGB -depth 16 pgm:-": "50350a3120310a36353533350a34a3",
  "xc:#4682b4 -colorspace HSL -colorspace sRGB -depth 16 pgm:-": "50350a3120310a36353533350a7952",
  "xc:cmyk(10%,20%,30%,40%) -depth 16 -compress none pgm:-": "50320a3120310a36353533350a31323138360a",
  "xc:#4682b4 -colorspace HSL -depth 16 -compress none pgm:-": "50320a3120310a36353533350a33303936350a",
  "xc:#4682b4 -colorspace Lab -depth 16 -compress none pgm:-": "50320a3120310a36353533350a33313736360a",
  "xc:#4682b4 -colorspace XYZ -depth 16 -compress none pgm:-": "50320a3120310a36353533350a31343433330a",
  "xc:#4682b4 -depth 16 -compress none pgm:-": "50320a3120310a36353533350a33313035380a",
  "xc:#4682b4 -colorspace RGB -depth 16 -compress none pgm:-": "50320a3120310a36353533350a31333437350a",
  "xc:#4682b4 -colorspace HSL -colorspace sRGB -depth 16 -compress none pgm:-": "50320a3120310a36353533350a33313035380a",
  "xc:cmyk(10%,20%,30%,40%) ( xc:#4682b4 -colorspace HSL ) -depth 16 pgm:-": "50350a3120310a36353533350a2f9a50350a3120310a36353533350a78f5"
};

const cases = [
    { name: "CMYK", input: ["xc:cmyk(10%,20%,30%,40%)"], hex: "2f9a" },
    { name: "HSL", input: ["xc:#4682b4", "-colorspace", "HSL"], hex: "78f5" },
    { name: "Lab", input: ["xc:#4682b4", "-colorspace", "Lab"], hex: "7c16" },
    { name: "XYZ", input: ["xc:#4682b4", "-colorspace", "XYZ"], hex: "3861" },
    { name: "sRGB", input: ["xc:#4682b4"], hex: "7952" },
    { name: "linear RGB", input: ["xc:#4682b4", "-colorspace", "RGB"], hex: "34a3" },
    { name: "HSL converted to sRGB", input: ["xc:#4682b4", "-colorspace", "HSL", "-colorspace", "sRGB"], hex: "7952" }
];

    for (const depth of [4, 16]) for (const ascii of [false, true]) {
        it.each(cases)(`sync: writes $name working intensity at depth ${depth}, ascii=${ascii}`, async ({ input, hex }) => {
            const args = [...input, "-depth", String(depth), ...(ascii ? ["-compress", "none"] : []), "pgm:-"];
            const expected = Buffer.from(references[args.join(" ")]!, "hex");
            if (depth === 16 && !ascii) expect(expected.subarray(-2).toString("hex")).toBe(hex);

            let output: Uint8Array;
            {
                const result = runMagickCliSync(args, new Map());
                expect(result.stderr).toBe("");
                expect(result.exitCode).toBe(0);
                output = result.stdoutBytes!;
            }
            if (ascii) expect(Buffer.from(output).toString().trim().split(/\s+/)).toEqual(expected.toString().trim().split(/\s+/));
            else expect(Buffer.from(output)).toEqual(expected);
        });
    }

it.each(["buffered", "retained", "sync"] as const)("%s: handles adjoined PGM frames and leaves working channels unchanged after -write", async mode => {
    const input = ["xc:cmyk(10%,20%,30%,40%)", "(", "xc:#4682b4", "-colorspace", "HSL", ")", "-depth", "16"];
    const info = ["-format", "%[colorspace] %[pixel:p{0,0}]\\n", "info:"];
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    const run = (tokens: string[]) => mode === "sync" ? runMagickCliSync(tokens, files)
        : runConvertCli(tokens, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    const before = await run([...input, ...info]);
    const after = await run([...input, "-write", "out.pgm", ...info]);
    expect(before.exitCode).toBe(0);
    expect(after.stderr).toBe("");
    expect(after.exitCode).toBe(0);
    expect(after.stdout).toBe(before.stdout);
    const expected = Buffer.from(references[[...input, "pgm:-"].join(" ")]!, "hex");
    expect(Buffer.from(mode === "retained" ? await readFuseFile(fs, "/out.pgm") : files.get("out.pgm")!)).toEqual(expected);
});

import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output for opaque black PAM images.
// ExportGrayAlphaQuantum omits the third pair in a three-pixel final byte.
const widths = [
    { width: 1, packed: "c0", line: "0080" },
    { width: 2, packed: "f0", line: "00c0" },
    { width: 3, packed: "f0", line: "00e0" },
    { width: 4, packed: "ff", line: "00f0" },
    { width: 5, packed: "ffc0", line: "00f8" },
    { width: 6, packed: "fff0", line: "00fc" },
    { width: 7, packed: "fff0", line: "00fe" },
    { width: 8, packed: "ffff", line: "00ff" }
];

it.each(widths)("matches packed one-bit GRAYA tails at width $width", ({ width, packed, line }) => {
    const input = Buffer.concat([
        Buffer.from(`P7\nWIDTH ${width}\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
        Buffer.from("000000000000ffff".repeat(width), "hex")
    ]);
    for (const [interlace, expected] of [["None", packed], ["Line", line], ["Plane", line]]) {
        const files = new Map([["/in.pam", input]]);
        const result = runMagickCliSync(["/in.pam", "-interlace", interlace!, "-depth", "1", "-endian", "MSB", "graya:/out.raw"], files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(expected);
    }
});

const input = Buffer.from("50370a574944544820330a48454947485420320a444550544820340a4d415856414c2036353533350a5455504c54595045205247425f414c5048410a454e444844520a005f0b0815b1205a2b0335ac40554afe55a760506af975a2804b8af4959da046aaefb598c041caead593e03ceae5f58e", "hex");

it.each(["sync", "buffered", "retained"])("matches the recorded two-row GRAYA tail through %s execution", async mode => {
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    const args = ["/in.pam", "-interlace", "None", "-depth", "1", "-endian", "MSB", "graya:/out.raw"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe("a050");
});

it.each([
    { coder: "gray", depth: "1", expected: "00" },
    { coder: "rgb", depth: "1", expected: "0000" },
    { coder: "rgba", depth: "1", expected: "1110" },
    { coder: "graya", depth: "8", expected: "00ff00ff00ff" }
])("preserves all three pixels for $coder at depth $depth", ({ coder, depth, expected }) => {
    const result = runMagickCliSync(["-size", "3x1", "xc:black", "-depth", depth, `${coder}:-`], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
});

it("applies the GRAYA tail quirk only at row ends across retained storage chunks", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = await runMagickCli(["-size", "4099x2", "xc:black", "-depth", "1", "graya:/out.raw"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(("ff".repeat(1024) + "f0").repeat(2));
});

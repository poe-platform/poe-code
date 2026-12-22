import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output for 16-bit grayscale PAM inputs.
const fixtures = [
    {
        name: "gray",
        samples: "010f157029d13e32529366f4",
        automatic: "50350a3320320a36353533350a010f157029d13e32529366f4",
        truecolor: "50360a3320320a36353533350a010f010f010f15701570157029d129d129d13e323e323e3252935293529366f466f466f4"
    },
    {
        name: "mono",
        samples: "0000ffff0000ffffffff0000",
        truecolor: "50360a3320320a36353533350a000000000000ffffffffffff000000000000ffffffffffffffffffffffff000000000000"
    }
];

for (const mode of ["buffered", "sync", "retained"] as const) {
    for (const fixture of fixtures) {
        it.each(fixture.automatic ? [false, true] : [true])(`${mode}: ${fixture.name} PNM honors explicit TrueColor=%s`, async explicit => {
            const input = Buffer.concat([
                Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 1\nMAXVAL 65535\nTUPLTYPE GRAYSCALE\nENDHDR\n"),
                Buffer.from(fixture.samples, "hex")
            ]);
            const files = new Map<string, Uint8Array>([["/in.pam", input]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.pam", input);
            const args = ["/in.pam", ...(explicit ? ["-type", "TrueColor"] : []), "pnm:/out.raw"];
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(explicit ? fixture.truecolor : fixture.automatic);
        });
    }
    it(`${mode}: intermediate PNM writes preserve TrueColor and binary encoding until the type changes`, async () => {
        const input = Buffer.from(fixtures[0]!.automatic!, "hex");
        const files = new Map<string, Uint8Array>([["/in.pgm", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pgm", input);
        const args = ["/in.pgm", "-type", "truecolor", "-compress", "None", "-write", "/color.pnm", "+compress", "-type", "Optimize", "/auto.pnm"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        for (const [path, expected] of [["/color.pnm", fixtures[0]!.truecolor], ["/auto.pnm", fixtures[0]!.automatic]] as const) {
            const output = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        }
    });
    it.each([false, true])(`${mode}: intermediate and final PNM sequences honor TrueColor with adjoin=%s`, async adjoin => {
        const input = Buffer.from(fixtures[0]!.automatic!, "hex");
        const files = new Map<string, Uint8Array>([["/in.pgm", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pgm", input);
        const args = ["/in.pgm", "-clone", "0", "-type", "TrueColor", adjoin ? "-adjoin" : "+adjoin", "-write", "/first.pnm", "/last.pnm"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        for (const name of ["first", "last"]) for (const suffix of adjoin ? [""] : ["-0", "-1"]) {
            const path = `/${name}${suffix}.pnm`;
            const output = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
            expect(Buffer.from(output).toString("hex")).toBe(fixtures[0]!.truecolor.repeat(adjoin ? 2 : 1));
        }
    });
}

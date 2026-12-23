import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI: RGBA16 PAM, white line 0,0 4,2.
const input = Buffer.from("50370a574944544820350a48454947485420330a444550544820340a4d415856414c2036353533350a5455504c54595045205247425f414c5048410a454e444844520a00000000000b00001ca906f100cc200039521bc4018dffff55fb3e79024e000072a46f10030f20008f4dad8903d0ffffabf6f9e404910000c89f542105522000e548bc400613ffff01f1324106d400001e9ab624079520003b4347e90856ffff57ece790091700007495951909d82000913e50840a99ffff", "hex");

for (const retained of [false, true]) {
    it.each([
        ["1", "fffffffffffffffff155efeeef88b05c5270389f21b9ffff000000000000000072a46f10030f20009d8db7f623b2ffffffffffffffffa4fbfffffffffffffffff680e7e9a724ffffffffffffffff205e1e9ab624079520003b4347e90856ffffffffffffffff205ef701f91af01eb05cffffffffffffffff"],
        ["2", "ffffffffffffffffffffffffffffffffcac0c2d5bbceffffffffffffffff2ab072a46f10030f2000e1cbe9e6bc6affffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffbb641e9ab624079520005c12669c31a3ffffffffffffffffbb64ffffffffffffffffffffffffffffffff"],
    ])(`preserves Q16 line samples at width %s (retained=${retained})`, async (width, expected) => {
        const files = new Map([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        try {
            if (retained) await writeFuseFile(filesystem, "/in.pam", input);
            const args = ["/in.pam", "-strokewidth", width, "-stroke", "white", "-fill", "none",
                "-draw", "line 0,0 4,2", "-depth", "16", "-endian", "MSB", "-write", "RGBA:/out.raw",
                "-format", "%w,%h,%X,%Y", "info:/out.meta"];
            const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
            const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
            expect(Buffer.from(metadata).toString()).toBe("5,3,+0,+0");
        } finally {
            await filesystem.destroy();
        }
    });
}

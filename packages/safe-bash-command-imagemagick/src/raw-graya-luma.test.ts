import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
    Buffer.from("005f0b0815b1205a2b0335ac40554afe55a760506af975a2804b8af4959da046aaefb598c041caead593e03ceae5f58e", "hex")
]);

// Recorded ImageMagick 7.1.2-36 Q16-HDRI output; the 4-bit cases also match 7.1.2-35.
const cases = [
    { coder: "graya", depth: 4, interlace: "None", hex: "0234678abddf" },
    { coder: "graya", depth: 4, interlace: "Line", hex: "036024708bd09ce0" },
    { coder: "graya", depth: 4, interlace: "Plane", hex: "03608bd024709ce0" },
    { coder: "graya", depth: 8, interlace: "None", hex: "0920344b5e7589a0b3cadef5" },
    { coder: "graya", depth: 8, interlace: "Line", hex: "09345e204b7589b3dea0caf5" },
    { coder: "graya", depth: 8, interlace: "Plane", hex: "09345e89b3de204b75a0caf5" },
    { coder: "graya", depth: 16, interlace: "None", hex: "0989205a342d4afe5ed175a28975a046b419caeadebdf58e" },
    { coder: "graya", depth: 16, interlace: "Line", hex: "0989342d5ed1205a4afe75a28975b419debda046caeaf58e" },
    { coder: "graya", depth: 16, interlace: "Plane", hex: "0989342d5ed18975b419debd205a4afe75a2a046caeaf58e" },
    { coder: "gray", depth: 4, interlace: "None", hex: "03608bd0" },
    { coder: "gray", depth: 8, interlace: "None", hex: "09345e89b3de" },
    { coder: "gray", depth: 16, interlace: "None", hex: "0989342d5ed18975b419debd" }
];

for (const mode of ["sync", "buffered", "retained"]) {
    it.each(cases)(`${mode}: exports $coder luma at depth $depth with $interlace interlace`, async ({ coder, depth, interlace, hex }) => {
        const args = ["/in.pam", "-interlace", interlace, "-depth", String(depth), "-endian", "MSB", `${coder}:/out.raw`];
        const files = new Map<string, Uint8Array>([["/in.pam", input]]);
        if (mode === "retained") {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.pam", input);
            expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
            expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(hex);
        } else {
            const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, files);
            expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
            expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(hex);
        }
    });
}

import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Exact RGBA8 output from ImageMagick 7.1.2-35 Q16-HDRI.
const input = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from(Array.from({ length: 24 }, (_, i) => i * 10))]);
const cases = [
    ["1x1+3+1", "+1.75+0", "000a14ffd2dce6ff3c4650ff5a646eff78828cff96a0aaffb4bec8ffd2dce6ff"],
    ["1x1+3+1", "+0.25+1.5", "000a14ff1e2832ff3c4650ff5a646effd2dce6ff96a0aaffb4bec8ffd2dce6ff"],
    ["1x1+1.5+0", "+3+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaffb4bec8ff1e2832ff"],
    ["1x1+3+1", "+1+0", "000a14ffd2dce6ff3c4650ff5a646eff78828cff96a0aaffb4bec8ffd2dce6ff"],
    ["1x1+1+0", "+3+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaffb4bec8ff1e2832ff"],
] as const;

for (const mode of ["command", "sync", "buffered", "retained"]) {
    it.each(cases)(`copies whole pixels for offsets (${mode}): %s %s`, async (geometry, offset, expected) => {
        const files = new Map([["in.ppm", input], ["out", Buffer.from("KEEP")]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
        const args = ["in.ppm", "-copy", geometry, offset, "PNG32:out"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const bytes = mode === "sync" || mode === "buffered" ? files.get("out")! : await readFuseFile(fs, "/out");
        const image = decodeImage(bytes);
        expect([image.width, image.height]).toEqual([4, 2]);
        expect(Buffer.from(image.data).toString("hex")).toBe(expected);
    });
}

import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCliSync } from "./index.js";

    for (const option of ["-roll", "-chop", "-border", "-shave"]) {
        for (const existing of [false, true]) {
            it.each(["garbage", "bogus", "2/1", "1,2", "1/2+1+2", "1,2+1+2", "+1+2garbage", "", ...(option === "-border" ? ["+2+1", "-1", "x"] : [])])(`sync ${option} rejects %s with existing output ${existing}`, async geometry => {
                const input = await sharp(Uint8Array.from(Array.from({ length: 15 }, (_, i) => (i + 1) * 10).flatMap(v => [v, v, v])), { raw: { width: 5, height: 3, channels: 3 } }).png().toBuffer();
                const original = await sharp(Uint8Array.from([7, 7, 7]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
                const files = new Map([["input.png", input]]);

                if (existing) {
                    files.set("out.png", original);

                }
                const args = ["input.png", option, geometry, "out.png"];

                const result = runConvertCliSync(args, files);
                expect(result.exitCode).toBe(1);
                expect(result.stderr).toContain(`invalid argument for option '${option}'`);
                expect(files.get("out.png")).toEqual(existing ? original : undefined);
            });
        }
    }

for (const option of ["-roll", "-chop"]) {
    it.each(["1:2+1+2", "+1,+2"])(`${option} accepts valid separator geometry %s`, async geometry => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        let stderr = "";
        const result = await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(["-size", "5x3", "xc:gray", option, geometry, "out.png"]).args,
            cwd: "/", env: {}, fs: filesystem, stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe(option === "-chop" && geometry === "+1,+2" ? `magick: geometry does not contain image '${geometry}'\n` : "");
        expect((await readFuseFile(filesystem, "/out.png")).length).toBeGreaterThan(0);
    });
}

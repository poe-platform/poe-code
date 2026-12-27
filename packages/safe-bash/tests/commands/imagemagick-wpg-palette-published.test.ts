import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

// Independently authored 4x2 images, checked against libwpg 0.3.4. A partial
// palette update precedes the bitmap, which uses both new and retained colors.
const fixtures = [
    { name: "WPG1", source: "/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDjQAABAAAAAAEStHIlaOM4HVRKwcVddjZgKqdy3xiFg4mYN/qq7Gu9kNzARU3S+b7lri/4UpDgoAAAIAUIwUk7F7Cw8EAAIABABIAEgABAEBATQQAA==",
        pixels: "UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/M4HV/0SsHP8=" },
    { name: "WPG2", source: "/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADABEAAAQAAAAAAARK0cAIlaOADOB1QBErBwAVddjAGYCqgB3LfEAiFg4AJmDfwCqrsYAu9kNAMwEVADdL5sA7lriAP+FKQAADAAUAAAEAFCMFACTsXsA1tbiABn7SQAAGwAOAAAAAAAAsASwBEgASAAADgALBAACAAMBAwEjAVYAAgAA",
        pixels: "UIwU/5Oxe//W1uL/GftJ/1CMFP+TsXv/Vddj/2YCqv8=" },
];

for (const fixture of fixtures) {
    test(`bundled ImageMagick preserves ${fixture.name} colors after a partial palette update`, async () => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
        const input = Buffer.from(fixture.source, "base64");
        try {
            await writeFuseFile(fs, "/input.wpg", input);
            for (const command of [
                "magick wpg:input.wpg -depth 8 rgba:output.rgba",
                "magick wpg:- -depth 8 rgba:output.rgba < input.wpg",
            ]) {
                await writeFuseFile(fs, "/output.rgba", Buffer.from("sentinel"));
                const result = await shell.exec(command, { signal: AbortSignal.timeout(10000) });
                assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
                    { exitCode: 0, stdout: "", stderr: "" });
                assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output.rgba")), Buffer.from(fixture.pixels, "base64"));
                assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.wpg")), input);
            }
        } finally {
            await shell.dispose();
            await fs.destroy();
        }
    });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes VICAR through suffix, prefix and stdout", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const input = await shell.exec("magick -size 17x11 xc:red chart.png");
        assert.equal(input.exitCode, 0, input.stderr);
        for (const [destination, path] of [["sample.vicar", "sample.vicar"], ["vicar:prefvicar", "prefvicar"], ["VICAR:upper", "upper"], ["vicar:-", undefined]] as const) {
            const result = await shell.exec(`magick chart.png ${destination}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
            const label = new TextDecoder().decode(bytes.subarray(0, 4096));
            assert.ok(label.startsWith("LBLSIZE=4096 FORMAT='BYTE'"));
            for (const field of ["RECSIZE=17", "ORG='BSQ'", "NL=11", "NS=17", "NB=1", "NBB=0", "NLB=0"]) assert.ok(label.includes(field), field);
            assert.equal(bytes.length, 4096 + 17 * 11);
            assert.ok(bytes.subarray(4096).every(sample => sample === 54));
            if (path) {
                const identified = await shell.exec(`identify -format '%m %wx%h' ${path}`);
                assert.equal(identified.exitCode, 0, identified.stderr);
                assert.equal(identified.stdout, "VICAR 17x11");
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefvicar", "sample.vicar", "upper"]);
    } finally { await shell.dispose(); await fs.destroy(); }
});

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const nativeSharp = createRequire(import.meta.url)("sharp") as typeof import("sharp").default;

test("bundled Optimize GIF keeps partial-alpha palette colors visible", async () => {
    const fs = createMemoryFuseFileSystem();
    try {
        const header = Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
        for (const [path, pixels] of [
            ["/a.pam", "ff0000ff00ff007f0000ff80ffff004000ffffc000000000"],
            ["/b.pam", "0000ff80ffff004000ffffc000000000ff0000ff00ff007f"],
            ["/opaque.pam", "ff0000ff00ff00ff0000ffffffff00ff00ffffff000000ff"]
        ] as const) await writeFuseFile(fs, path, Buffer.concat([header, Buffer.from(pixels, "hex")]));
        const errors: Uint8Array[] = [];
        const result = await createMagickCommand().execute({
            command: "magick",
            args: ["-dispose", "Background", "-delay", "0", "/a.pam", "-delay", "7", "/b.pam", "-delay", "13", "/a.pam", "-delay", "21", "/opaque.pam", "-layers", "Optimize", "-loop", "3", "/out.gif"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
            stdout: { async write() { assert.fail("unexpected stdout"); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const output = nativeSharp(await readFuseFile(fs, "/out.gif"), { animated: true });
        assert.equal((await output.metadata()).loop, 3);
        assert.deepEqual((await output.metadata()).delay, [0, 70, 130, 210]);
        // Playback recorded with ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
        assert.equal((await output.ensureAlpha().raw().toBuffer()).toString("hex"), [
            "ff0000ff00ff00ff0000ffffffff00ff00ffffff00000000",
            "0000ffffffff00ff00ffffffffff00ffff0000ff00ff00ff",
            "ff0000ff00ff00ff0000ffffffff00ff00ffffff00000000",
            "ff0000ff00ff00ff0000ffffffff00ff00ffffff000000ff"
        ].join(""));
    } finally {
        await fs.destroy();
    }
});

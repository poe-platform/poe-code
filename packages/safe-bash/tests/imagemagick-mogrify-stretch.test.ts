import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMogrifyCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled mogrify accepts font stretch without altering undrawn pixels and rejects invalid operands", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const created = await shell.exec("magick -size 2x2 xc:red /in.png");
        assert.equal(created.exitCode, 0, created.stderr);
        const original = await readFuseFile(fs, "/in.png");
        const command = createMogrifyCommand();
        for (const args of [["-stretch", "Normal"], ["-stretch", "Condensed"], ["-stretch", "Condensed", "+stretch"]]) {
            let stderr = "";
            const result = await command.execute({ command: "mogrify", args: [...args, "/in.png"],
                fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            assert.equal(result.exitCode, 0, stderr);
            const pixels = await shell.exec("magick /in.png -depth 8 rgb:-");
            assert.equal(pixels.exitCode, 0, pixels.stderr);
            assert.deepEqual(pixels.stdoutBytes, Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]));
        }
        for (const [args, diagnostic] of [
            [["-stretch", "Bogus", "/in.png"], "unrecognized style type"],
            [["-stretch", "", "/in.png"], "unrecognized style type"],
            [["-stretch"], "missing required argument"],
        ] as const) {
            await writeFuseFile(fs, "/in.png", original);
            let stderr = "";
            const result = await command.execute({ command: "mogrify", args,
                fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            assert.equal(result.exitCode, 1);
            assert.ok(stderr.toLowerCase().includes(diagnostic), stderr);
            assert.deepEqual(await readFuseFile(fs, "/in.png"), original);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled mogrify selects fonts by stretch and resets to UndefinedStretch through the shell", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { XDG_CONFIG_HOME: "/config" } }).use(imagemagickCommands());
    try {
        await mkdirFusePath(fs, "/config");
        await mkdirFusePath(fs, "/config/ImageMagick");
        await writeFuseFile(fs, "/normal.ttf", readFileSync(new URL("./fixtures/font-encoding/encoding-shapes.ttf", import.meta.url)));
        // Two deliberately distinct fonts in one fixture family make selection observable.
        await writeFuseFile(fs, "/config/ImageMagick/type.xml", new TextEncoder().encode(
            '<typemap><type name="FixtureNormal" family="StretchFixture" style="Normal" weight="400" stretch="Normal" glyphs="/normal.ttf"/>' +
            '<type name="FixtureCondensed" family="StretchFixture" style="Normal" weight="400" stretch="Condensed" glyphs="/.media-runtime/fallback.otf"/></typemap>'));
        // Recorded ImageMagick 7.1.2-35 Q16-HDRI, same fonts/type map and commands below.
        // UndefinedStretch selects the first matching family entry, FixtureCondensed.
        const cases = [
            { settings: "", font: "/.media-runtime/fallback.otf", hash: "fbc0450c7944c445db6ec4176e87825a79ec3eb9688071250bfddbaa6120d46e" },
            { settings: "-stretch Normal", font: "/normal.ttf", hash: "ecd3b3d5b5eddacf35bb0ef405aaf8f9c5fb4160a4495d8aeb6d65062a15da58" },
            { settings: "-stretch Condensed", font: "/.media-runtime/fallback.otf", hash: "fbc0450c7944c445db6ec4176e87825a79ec3eb9688071250bfddbaa6120d46e" },
            { settings: "-stretch Normal +stretch", font: "/.media-runtime/fallback.otf", hash: "fbc0450c7944c445db6ec4176e87825a79ec3eb9688071250bfddbaa6120d46e" },
        ];
        for (const { settings, font, hash } of cases) {
            const created = await shell.exec("magick -size 24x16 xc:white /in.png");
            assert.equal(created.exitCode, 0, created.stderr);
            const drawn = await shell.exec(`mogrify -debug annotate -family StretchFixture ${settings} -pointsize 12 -draw "text 2,12 'A'" /in.png`);
            assert.equal(drawn.exitCode, 0, drawn.stderr);
            assert.ok(drawn.stderr.includes(`Font ${font};`), drawn.stderr);
            const pixels = await shell.exec("magick /in.png -depth 8 rgb:-");
            assert.equal(pixels.exitCode, 0, pixels.stderr);
            assert.equal(createHash("sha256").update(pixels.stdoutBytes).digest("hex"), hash, settings);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});

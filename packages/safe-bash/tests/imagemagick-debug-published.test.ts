import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick keeps local coder diagnostics separate from image bytes", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
    const pixels = new Uint8Array([10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255]);
    try {
        await writeFuseFile(fs, "/in.rgba", pixels);
        const png = await shell.exec("magick -size 2x2 -depth 8 rgba:/in.rgba /in.png");
        assert.equal(png.exitCode, 0, png.stderr);
        for (const options of ["-debug None", "-log '%e'", "-debug Coder +debug", "-debug Coder -log '%e'"]) {
            const result = await shell.exec(`magick ${options} /in.png -depth 8 rgba:- > /out.rgba`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stdout, "");
            assert.deepEqual(await readFuseFile(fs, "/out.rgba"), pixels);
            if (options === "-debug Coder -log '%e'") assert.ok(result.stderr.length > 0, "Coder must emit diagnostic events");
            else assert.equal(result.stderr, "");
        }
        const args = createCommandArguments(["-debug", "Coder", "-log", "[%d] %e", "/in.png", "-depth", "8", "rgba:-"]);
        const output: Uint8Array[] = [];
        let diagnostics = "";
        const sdk = await createMagickCommand({ limits: { maxInputBytes: 65536 } }).execute({
            command: "magick", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { output.push(bytes.slice()); } },
            stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } }
        });
        assert.equal(sdk.exitCode, 0, diagnostics);
        assert.deepEqual(new Uint8Array(Buffer.concat(output)), pixels);
        assert.ok(diagnostics.includes("[Coder]"), diagnostics);
        const invalid = await shell.exec("magick -debug InvalidDomain /in.png rgba:-");
        assert.notEqual(invalid.exitCode, 0);
        assert.ok(invalid.stderr.toLowerCase().includes("event"), invalid.stderr);
        for (const flag of ["-debug", "-log"]) {
            const missing = await shell.exec(`magick /in.png ${flag}`);
            assert.notEqual(missing.exitCode, 0);
            assert.ok(missing.stderr.includes("missing") && missing.stderr.includes(flag), missing.stderr);
        }
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});

test("bundled ImageMagick debugging preserves command input limits", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 1 } }));
    try {
        await writeFuseFile(fs, "/in.rgba", new Uint8Array(16));
        const result = await shell.exec("magick -debug Coder -size 2x2 -depth 8 rgba:/in.rgba rgba:-");
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("input") && result.stderr.includes("exceed"), result.stderr);
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});

test("bundled ImageMagick bounds diagnostic output and cancels during logging", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxOutputBytes: 128 } }));
    try {
        await writeFuseFile(fs, "/in.rgba", new Uint8Array(16));
        const limited = await shell.exec("magick -debug Coder -size 2x2 -depth 8 rgba:/in.rgba png:-");
        assert.notEqual(limited.exitCode, 0);
        assert.ok(limited.stderr.includes("output limit exceeded"), limited.stderr);
        assert.ok(Buffer.byteLength(limited.stderr) < 256);
        const args = createCommandArguments(["-debug", "Coder", "-size", "2x2", "-depth", "8", "rgba:/in.rgba", "png:-"]);
        const controller = new AbortController();
        const reason = new Error("cancel on coder event");
        let diagnosticBytes = 0;
        await assert.rejects(async () => createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
            signal: controller.signal, stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { diagnosticBytes += bytes.length; if (bytes.length) controller.abort(reason); } }
        }), error => error === reason);
        assert.ok(diagnosticBytes > 0);
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
